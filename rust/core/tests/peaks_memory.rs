//! Waveform peaks must not hold the song in memory. This file has one test so
//! that the counting allocator sees nothing else.
#![expect(clippy::unwrap_used, reason = "a test ends where something unexpected happens")]

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};

use aurora_core::scanner::peaks::extract_peaks;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static HIGH: AtomicUsize = AtomicUsize::new(0);

struct Counting;

// SAFETY: all is handed on to the system's allocator; only the sizes are counted.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let live = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        HIGH.fetch_max(live, Ordering::Relaxed);
        // SAFETY: the caller keeps the promises of this very call.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        // SAFETY: the caller keeps the promises of this very call.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A mono 16-bit WAV that gets louder by one step every second.
fn staircase(path: &std::path::Path, seconds: u32) {
    const RATE: u32 = 8000;
    let data = seconds * RATE * 2;
    let mut file = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
    let mut header = b"RIFF".to_vec();
    header.extend((36 + data).to_le_bytes());
    header.extend(b"WAVEfmt ");
    header.extend(16u32.to_le_bytes());
    header.extend(1u16.to_le_bytes());
    header.extend(1u16.to_le_bytes());
    header.extend(RATE.to_le_bytes());
    header.extend((RATE * 2).to_le_bytes());
    header.extend(2u16.to_le_bytes());
    header.extend(16u16.to_le_bytes());
    header.extend(b"data");
    header.extend(data.to_le_bytes());
    file.write_all(&header).unwrap();
    for second in 0..seconds {
        let level = (32_000 * (second + 1) / seconds) as i16;
        for _ in 0..RATE {
            file.write_all(&level.to_le_bytes()).unwrap();
        }
    }
    file.flush().unwrap();
}

/// Peaks and the most memory the call had allocated at once.
fn measure(path: &std::path::Path) -> (Vec<f32>, usize) {
    let before = LIVE.load(Ordering::Relaxed);
    HIGH.store(before, Ordering::Relaxed);
    let peaks = extract_peaks(path.to_str().unwrap(), 1000).unwrap();
    (peaks, HIGH.load(Ordering::Relaxed) - before)
}

#[test]
fn memory_stays_flat_as_the_file_grows() {
    let dir = tempfile::tempdir().unwrap();
    let mut used = Vec::new();
    for seconds in [100u32, 2000] {
        let path = dir.path().join(format!("{seconds}.wav"));
        staircase(&path, seconds);
        let (peaks, bytes) = measure(&path);
        used.push(bytes);
        assert_eq!(peaks.len(), 1000);
        // A bin is 0.1 s or 2 s, so the loudest second it touches is known.
        for (i, peak) in peaks.iter().enumerate() {
            let second = ((i as u32 + 1) * seconds - 1) / 1000;
            let want = (32_000 * (second + 1) / seconds) as f32 / 32768.0;
            let step = (32_000 / seconds) as f32 / 32768.0;
            assert!((peak - want).abs() <= step + 1e-4, "{seconds} s bin {i}: {peak} vs {want}");
        }
    }
    println!("peak allocation: {} and {} bytes", used[0], used[1]);
    assert!(used[1] < 4 << 20, "33 minutes took {} bytes", used[1]);
    assert!(used[1] < used[0] + (256 << 10), "memory grew with length: {used:?}");
}
