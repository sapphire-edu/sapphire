// Operational knobs for the social layer. Every one of them can be changed by editing the
// service environment and restarting, so no rollout decision here needs a new binary.

use std::io;

use crate::profile;

#[derive(Clone)]
pub(crate) struct Flags {
    /// Accepted username changes an account may make in a rolling day (and then waits).
    pub(crate) username_changes_per_day: u32,
}

impl Default for Flags {
    fn default() -> Self {
        Self {
            username_changes_per_day: profile::DEFAULT_CHANGES_PER_DAY,
        }
    }
}

impl Flags {
    pub(crate) fn from_env() -> io::Result<Self> {
        let mut flags = Self::default();
        if let Ok(value) = std::env::var("SAPPHIRE_USERNAME_CHANGES_PER_DAY") {
            flags.username_changes_per_day = match value.trim().parse::<u32>() {
                // One change a day is a usable floor; the ceiling stops the knob disabling the
                // limit by accident.
                Ok(per_day) if (1..=50).contains(&per_day) => per_day,
                _ => {
                    return Err(io::Error::other(
                        "SAPPHIRE_USERNAME_CHANGES_PER_DAY must be between 1 and 50",
                    ));
                }
            };
        }
        Ok(flags)
    }
}
