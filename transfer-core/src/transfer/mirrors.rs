//! Opportunistic striping across URLs explicitly supplied for a
//! publisher-provided SHA-256. An ETag is *not* shared across origins.
//! Every URL has its own representation checks; the final on-disk SHA-256
//! remains mandatory. A mirror supplements (never increases) the per-file
//! slot budget. A bad/hung mirror loses its slot to the primary.
use super::{digest, fingerprint, partial_total, validator, Record, Source, Span, PARALLEL_MIN};
use reqwest::Response;
use std::{collections::HashSet, sync::Mutex, time::Duration};
use url::Url;

#[derive(Default)]
struct State {
    busy: bool,
    disabled: bool,
    identity: Option<(String, String)>,
}

struct Lane<'a> {
    source: Source<'a>,
    state: Mutex<State>,
}

pub(super) struct Lease<'a>(&'a Mutex<State>);
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).busy = false;
    }
}

pub(super) struct Mirrors<'a> {
    lanes: Vec<Lane<'a>>,
    expected: &'a str,
    total: u64,
}

impl<'a> Mirrors<'a> {
    pub fn new(
        source: &Source<'a>,
        rec: &'a Record,
        total: u64,
        slots: usize,
        retry: u32,
    ) -> Option<Self> {
        if slots < 2
            || retry > 0
            || source.login.is_some()
            || total < PARALLEL_MIN
            || source.url != rec.job.url
            || rec.job.mirrors.is_empty()
        {
            return None;
        }
        let expected = rec.job.expected_sha256.as_deref()?;
        let mut hosts = HashSet::new();
        let mut lanes = Vec::new();
        for url in &rec.job.mirrors {
            let Ok(u) = Url::parse(url) else { continue };
            let Some(host) = u.host_str() else { continue };
            // At most one supplementary connection per alternate host.
            if !hosts.insert(host.trim_end_matches('.').to_lowercase()) {
                continue;
            }
            lanes.push(Lane {
                source: Source {
                    engine: source.engine,
                    url,
                    login: None,
                },
                state: Mutex::default(),
            });
        }
        Some(Self {
            lanes,
            expected,
            total,
        })
    }

    pub fn used(&self) -> bool {
        self.lanes.iter().any(|l| {
            l.state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .identity
                .is_some()
        })
    }

    pub async fn ranged(&self, span: Span) -> Option<(Response, Lease<'_>)> {
        for lane in &self.lanes {
            let prior = {
                let mut state = lane.state.lock().unwrap_or_else(|e| e.into_inner());
                if state.busy || state.disabled {
                    continue;
                }
                state.busy = true;
                state.identity.clone()
            };
            let lease = Lease(&lane.state);
            let tag = prior.as_ref().map(|(_, validator)| validator.as_str());
            let res =
                tokio::time::timeout(Duration::from_secs(3), lane.source.fetch(Some(span), tag))
                    .await;
            if let Ok(Ok(response)) = res {
                let origin = fingerprint(response.url().as_str().as_bytes());
                if let Some(token) = validator(response.headers()) {
                    let identity = (origin, token);
                    if prior.as_ref().is_none_or(|p| p == &identity)
                        && partial_total(&response, span, Some(self.total)).is_ok()
                        && digest(response.headers(), "repr-digest")
                            .is_ok_and(|hash| hash.as_deref().is_none_or(|h| h == self.expected))
                        && digest(response.headers(), "content-digest").is_ok()
                    {
                        lane.state
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .identity = Some(identity);
                        return Some((response, lease));
                    }
                }
            }
            // Dropping the lease releases this lane, but no more work
            // is offered to this URL for the rest of the attempt.
            lane.state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .disabled = true;
            return None;
        }
        None
    }
}
