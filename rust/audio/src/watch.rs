use crate::Output;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A device may cease to be the default a moment before it is gone.
const MOMENT: Duration = Duration::from_secs(1);

/// Tells when the device that sound goes to by default is gone (headphones pulled out, Bluetooth
/// off), for a player that goes on over the next one without a word. Another choice of device is
/// no loss.
pub struct DeviceWatch {
    output: Arc<dyn Output>,
    device: Option<String>,
    left: Option<(String, Instant)>,
}

impl DeviceWatch {
    pub fn new(output: Arc<dyn Output>) -> Self {
        let device = output.default_device();
        DeviceWatch { output, device, left: None }
    }

    /// To be asked again and again; true once for each loss.
    pub fn is_lost(&mut self) -> bool {
        let now = self.output.default_device();
        if now != self.device
            && let Some(before) = std::mem::replace(&mut self.device, now)
        {
            self.left = Some((before, Instant::now()));
        }
        let Some((before, since)) = &self.left else { return false };
        let lost = !self.output.is_there(before);
        if lost || since.elapsed() > MOMENT {
            self.left = None;
        }
        lost
    }
}
