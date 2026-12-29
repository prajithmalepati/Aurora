//! Make the sidecar die with the shell. Linux: PR_SET_PDEATHSIG. Windows: a
//! kill-on-close job object. macOS: relies on the server's parent-pid poll
//! (`AURORA_PARENT_PID`).

use std::process::{Child, Command};

/// Linux: ask the kernel to SIGTERM the child when the spawning thread's
/// process dies. No-op elsewhere.
pub(crate) fn configure_parent_death(cmd: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: only async-signal-safe calls (prctl) between fork and exec.
        unsafe {
            cmd.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = cmd;
}

/// Windows: put the child in a job object that kills it when the shell's last
/// handle to the job closes (i.e. when the shell dies). No-op elsewhere.
pub(crate) fn adopt_child(child: &Child) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use std::sync::OnceLock;
        use windows_sys::Win32::Foundation::HANDLE;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        static JOB: OnceLock<isize> = OnceLock::new();
        // SAFETY: the structure is plain numbers, for which zero is valid, and outlives the call that reads it.
        let job = *JOB.get_or_init(|| unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return 0;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                return 0;
            }
            h as isize
        });
        if job != 0 {
            // SAFETY: both handles are valid; the job handle is intentionally never closed.
            unsafe {
                AssignProcessToJobObject(job as HANDLE, child.as_raw_handle() as HANDLE);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = child;
}
