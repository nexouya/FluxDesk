//! RFC 9110 §§8.8, 13.1.5, 14.4 and 15.3.7.3: never stitch responses
//! unless their offsets, effective resource and strong validator agree.
use super::{hex, Credentials, Engine, Failure, Result, Span};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{
    header::{
        HeaderMap, ACCEPT_ENCODING, ACCEPT_RANGES, CONTENT_ENCODING, CONTENT_RANGE, DATE, ETAG,
        IF_RANGE, LAST_MODIFIED, RANGE, RETRY_AFTER, USER_AGENT,
    },
    Response, StatusCode,
};
use std::time::{Duration, SystemTime};

pub(super) struct Source<'a> {
    pub engine: &'a Engine,
    pub url: &'a str,
    pub login: Option<&'a Credentials>,
}

impl Source<'_> {
    pub async fn fetch(&self, range: Option<Span>, tag: Option<&str>) -> Result<Response> {
        let mut req = self
            .engine
            .0
            .client
            .get(self.url)
            .header(ACCEPT_ENCODING, "identity")
            .header("want-content-digest", "sha-256=10")
            .header("want-repr-digest", "sha-256=10");
        if let Some((username, password)) = self.login {
            req = req.basic_auth(username, Some(password));
        }
        if let Some(ua) = self.engine.lock().data.settings["userAgent"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            req = req.header(USER_AGENT, ua);
        }
        if let Some(span) = range {
            req = req.header(RANGE, format!("bytes={}-{}", span.start, span.end - 1));
            if let Some(tag) = tag {
                req = req.header(IF_RANGE, tag);
            }
        }
        let response = req.send().await.map_err(network)?;
        let status = response.status();
        let headers = response.headers();
        match status.as_u16() {
            200 | 206 => {}
            400 | 405 | 412 | 416 | 501 if range.is_some() => return Err(Failure::Fresh),
            408 | 425 | 429 | 500 | 502 | 503 | 504 => {
                let wait = headers
                    .get(RETRY_AFTER)
                    .and_then(|v| v.to_str().ok())
                    .and_then(retry_after);
                if wait.is_some_and(|t| t > Duration::from_secs(60)) {
                    return Err(Failure::Source(format!(
                        "HTTP {status}: retry later (server requested more than a minute)"
                    )));
                }
                return Err(Failure::Retry(format!("HTTP {status}"), wait));
            }
            _ => return Err(Failure::Source(format!("HTTP {status}"))),
        }
        if headers
            .get_all(CONTENT_ENCODING)
            .iter()
            .any(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"))
        {
            return Err(Failure::Source(
                "Server returned a non-identity encoding".into(),
            ));
        }
        if status == StatusCode::OK && headers.contains_key(CONTENT_RANGE) {
            return Err(Failure::Source(
                "Unexpected Content-Range on a complete response".into(),
            ));
        }
        Ok(response)
    }
}

fn retry_after(value: &str) -> Option<Duration> {
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    Some(
        httpdate::parse_http_date(value)
            .ok()?
            .duration_since(SystemTime::now())
            .unwrap_or_default(),
    )
}

pub(super) fn network(error: reqwest::Error) -> Failure {
    let fatal = error.is_redirect() || error.is_builder();
    let message = error.without_url().to_string();
    if fatal {
        Failure::Source(message)
    } else {
        Failure::Retry(message, None)
    }
}

pub(super) fn validator(headers: &HeaderMap) -> Option<String> {
    if headers.get_all(ETAG).iter().count() > 1 {
        return None;
    }
    if let Some(etag) = headers.get(ETAG) {
        let tag = etag.to_str().ok()?;
        if (2..4096).contains(&tag.len())
            && tag.starts_with('"')
            && tag.ends_with('"')
            && tag[1..tag.len() - 1]
                .bytes()
                .all(|c| c == 0x21 || (0x23..=0x7e).contains(&c))
        {
            return Some(tag.to_owned());
        }
        return None;
    }
    // Conservative Last-Modified fallback only when no ETag was supplied.
    if headers.get_all(LAST_MODIFIED).iter().count() != 1
        || headers.get_all(DATE).iter().count() != 1
    {
        return None;
    }
    let modified = headers.get(LAST_MODIFIED)?.to_str().ok()?;
    let date = httpdate::parse_http_date(headers.get(DATE)?.to_str().ok()?).ok()?;
    let m = httpdate::parse_http_date(modified).ok()?;
    (date.duration_since(m).ok()?.as_secs() >= 60).then(|| modified.to_owned())
}

pub(super) fn advertises_ranges(headers: &HeaderMap) -> bool {
    headers
        .get(ACCEPT_RANGES)
        .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"bytes"))
}

fn number(s: &str) -> Option<u64> {
    if !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn checked_range(
    value: &str,
    requested: Span,
    known: Option<u64>,
    length: Option<u64>,
) -> Option<u64> {
    let (unit, rest) = value.split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (interval, total) = rest.split_once('/')?;
    let (start, end) = interval.split_once('-')?;
    let start = number(start)?;
    let end = number(end)?.checked_add(1)?;
    let total = number(total)?;
    if start != requested.start
        || end <= start
        || end != requested.end.min(total)
        || known.is_some_and(|n| n != total)
        || length.is_some_and(|n| n != end - start)
    {
        return None;
    }
    Some(total)
}

pub(super) fn partial_total(
    response: &Response,
    requested: Span,
    known: Option<u64>,
) -> Result<u64> {
    if response.status() != StatusCode::PARTIAL_CONTENT
        || response.headers().get_all(CONTENT_RANGE).iter().count() != 1
    {
        return Err(Failure::Fresh);
    }
    let field = response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|h| h.to_str().ok())
        .ok_or(Failure::Fresh)?;
    checked_range(field, requested, known, response.content_length()).ok_or(Failure::Fresh)
}

/// RFC 9530: Content-Digest refers to this response's bytes; Repr-Digest
/// refers to the whole object. Only a SHA-256 dictionary member is supported.
pub(super) fn digest(headers: &HeaderMap, name: &str) -> Result<Option<String>> {
    let bad = || Failure::Source(format!("Invalid {name} SHA-256 field"));
    let mut found = None;
    for value in headers.get_all(name) {
        let value = value.to_str().map_err(|_| bad())?;
        for member in value.split(',').map(str::trim) {
            let (key, value) = member.split_once('=').unwrap_or((member, ""));
            if key.trim() != "sha-256" {
                continue;
            }
            if found.is_some() {
                return Err(bad());
            }
            let encoded = value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .strip_prefix(':')
                .and_then(|s| s.strip_suffix(':'))
                .ok_or_else(bad)?;
            let bytes = STANDARD.decode(encoded).map_err(|_| bad())?;
            if bytes.len() != 32 {
                return Err(bad());
            }
            found = Some(hex(&bytes));
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn must_validate_all_range_boundaries() {
        let last = Span {
            start: 40,
            end: 100,
        };
        assert_eq!(
            checked_range("bytes 40-99/100", last, Some(100), Some(60)),
            Some(100)
        );
        for s in [
            "bytes 39-99/100",
            "bytes 42-99/100",
            "bytes 40-98/100",
            "bytes 40-99/*",
            "items 40-99/100",
            "bytes 40-18446744073709551615/0",
            "bytes +40-99/100",
            "bytes 40-99/+100",
        ] {
            assert_eq!(checked_range(s, last, Some(100), Some(60)), None);
        }
        assert_eq!(
            checked_range("bytes 40-99/100", last, Some(100), Some(61)),
            None
        );
        assert_eq!(
            checked_range("bytes 40-99/100", last, Some(101), Some(60)),
            None
        );
        let bounded = Span { start: 1, end: 10 };
        assert_eq!(
            checked_range("bytes 1-9/30", bounded, Some(30), None),
            Some(30)
        );
        assert_eq!(
            checked_range("bytes 1-10/30", bounded, Some(30), None),
            None
        );
    }
    #[test]
    fn weak_etag_never_permits_resume() {
        let mut h = HeaderMap::new();
        for invalid in ["W/\"test\"", "\"abc xyz\"", "\"abc\",\"xyz\""] {
            h.insert(ETAG, invalid.parse().unwrap());
            assert_eq!(validator(&h), None);
        }
        h.insert(ETAG, "\"abc\"".parse().unwrap());
        assert_eq!(validator(&h).as_deref(), Some("\"abc\""));
        h.append(ETAG, "\"123\"".parse().unwrap());
        assert_eq!(validator(&h), None);
    }
    #[test]
    fn weak_dates_never_used_in_if_range() {
        let mut h = HeaderMap::new();
        h.insert(DATE, "Wed, 21 Oct 2015 07:28:00 GMT".parse().unwrap());
        h.insert(
            LAST_MODIFIED,
            "Wed, 21 Oct 2015 07:27:20 GMT".parse().unwrap(),
        );
        assert!(validator(&h).is_none());
        h.insert(
            LAST_MODIFIED,
            "Wed, 21 Oct 2015 06:00:00 GMT".parse().unwrap(),
        );
        assert!(validator(&h).is_some());
    }
    #[test]
    fn digest_parsing_rejects_ambiguous_fields() {
        let mut h = HeaderMap::new();
        let valid = "sha-256=:jjcgBDWNAtbYUXI37CVG3gRuGOAjaaDRGpIUFsdyepQ=:";
        h.insert("content-digest", valid.parse().unwrap());
        assert_eq!(digest(&h, "content-digest").unwrap().unwrap().len(), 64);
        h.append("content-digest", valid.parse().unwrap());
        assert!(digest(&h, "content-digest").is_err());
        h.insert("content-digest", "sha-256=:AA==:".parse().unwrap());
        assert!(digest(&h, "content-digest").is_err());
    }
}
