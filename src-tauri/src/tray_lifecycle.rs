//! Small, host-independent policy shared by the real Windows event handlers
//! and the lifecycle tests. No WebView, timer or Explorer session is required.
use std::sync::atomic::{AtomicBool, Ordering};

pub const SHOW: &str = "fluxdesk-tray-show";
pub const HIDE: &str = "fluxdesk-tray-hide";
pub const EXIT: &str = "fluxdesk-tray-exit";

#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Show,
    Hide,
    Exit,
    Ignore,
}

pub fn menu_action(id: &str) -> Action {
    // Tauri menu events also include unrelated application menus.
    match id {
        SHOW => Action::Show,
        HIDE => Action::Hide,
        EXIT => Action::Exit,
        _ => Action::Ignore,
    }
}

pub fn close_action(label: &str, tray_installed: bool) -> Action {
    match (label, tray_installed) {
        ("main", true) => Action::Hide,
        ("main", false) => Action::Exit,
        _ => Action::Ignore,
    }
}

/// A second Quit while a save or its confirmation is pending must not kill
/// the worker or launch a second dialog. Declining an unsafe exit re-arms it.
#[derive(Default)]
pub struct ExitGate(AtomicBool);

impl ExitGate {
    pub fn try_begin(&self) -> bool {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub fn cancel(&self) {
        self.0.store(false, Ordering::Release);
    }
}

pub struct Labels {
    pub show: &'static str,
    pub hide: &'static str,
    pub exit: &'static str,
}

pub fn labels(english: bool) -> Labels {
    if english {
        Labels {
            show: "Show FluxDesk",
            hide: "Hide FluxDesk",
            exit: "Exit FluxDesk",
        }
    } else {
        Labels {
            show: "نمایش FluxDesk",
            hide: "پنهان کردن FluxDesk",
            exit: "خروج از FluxDesk",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Ready,
    Transferring,
    Percent(u64),
}

impl Status {
    // Never send file names, locations or URLs to the public shell tooltip.
    pub fn tooltip(self, english: bool) -> String {
        let text = match (self, english) {
            (Self::Ready, true) => "Ready",
            (Self::Ready, false) => "آماده",
            (_, true) => "Downloading",
            (_, false) => "در حال دانلود",
        };
        match self {
            Self::Percent(n) => format!("FluxDesk · {text} · {}%", n.min(100)),
            _ => format!("FluxDesk · {text}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_a_task_is_not_an_application_command() {
        for tray in [false, true] {
            for label in ["task-add", "task-transfer-42", "main-copy", ""] {
                assert_eq!(close_action(label, tray), Action::Ignore);
            }
        }
    }

    #[test]
    fn closing_main_keeps_transfers_alive_only_with_a_way_back() {
        assert_eq!(close_action("main", true), Action::Hide);
        assert_eq!(close_action("main", false), Action::Exit);
    }

    #[test]
    fn ignores_status_and_unrelated_menus() {
        assert_eq!(menu_action("exit"), Action::Ignore);
        assert_eq!(menu_action("fluxdesk-tray-status"), Action::Ignore);
        assert_eq!(menu_action("fluxdesk-tray-exit-extra"), Action::Ignore);
        assert_eq!(menu_action(SHOW), Action::Show);
        assert_eq!(menu_action(HIDE), Action::Hide);
        assert_eq!(menu_action(EXIT), Action::Exit);
    }

    #[test]
    fn quit_is_single_flight_and_a_declined_exit_can_retry() {
        let gate = ExitGate::default();
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..16).map(|_| scope.spawn(|| gate.try_begin())).collect();
            let outcomes = handles.into_iter().map(|h| h.join().unwrap());
            assert_eq!(outcomes.filter(|won| *won).count(), 1);
        });
        assert!(!gate.try_begin());
        gate.cancel();
        assert!(gate.try_begin());
        assert!(!gate.try_begin());
    }

    #[test]
    fn bilingual_status_fits_notifyicondata_and_does_not_invent_a_percentage() {
        for en in [false, true] {
            let menu = labels(en);
            assert_ne!(menu.show, menu.hide);
            assert_ne!(menu.show, menu.exit);
            assert_ne!(menu.hide, menu.exit);
            for status in [
                Status::Ready,
                Status::Transferring,
                Status::Percent(u64::MAX),
            ] {
                let tip = status.tooltip(en);
                assert!(tip.starts_with("FluxDesk"));
                assert!(tip.encode_utf16().count() < 128);
                assert!(!tip.contains('\0'));
                assert_eq!(tip.contains("100%"), matches!(status, Status::Percent(_)));
            }
            assert!(Status::Percent(42).tooltip(en).ends_with("42%"));
        }
        assert_ne!(labels(true).exit, labels(false).exit);
        assert_ne!(Status::Ready.tooltip(true), Status::Ready.tooltip(false));
    }
}
