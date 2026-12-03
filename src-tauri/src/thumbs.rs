use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use tauri::{AppHandle, Manager};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

pub const THUMB_WIDTH: u32 = 320;
pub const CACHE_CAP_BYTES: u64 = 200 * 1024 * 1024;

pub fn cache_key(path: &str, size: u64, mtime: u64) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in format!("{path}\0{size}\0{mtime}").bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

pub enum Cached {
    Hit { jpg: PathBuf, duration: Option<f64> },
    Failed,
    Miss,
}

pub fn lookup(dir: &Path, key: &str) -> Cached {
    let jpg = dir.join(format!("{key}.jpg"));
    if jpg.is_file() {
        // touch so eviction treats it as recently used
        if let Ok(f) = std::fs::File::options().write(true).open(&jpg) {
            let _ = f.set_modified(SystemTime::now());
        }
        let duration = std::fs::read_to_string(dir.join(format!("{key}.meta")))
            .ok()
            .and_then(|s| s.trim().parse().ok());
        return Cached::Hit { jpg, duration };
    }
    if dir.join(format!("{key}.fail")).is_file() {
        return Cached::Failed;
    }
    Cached::Miss
}

// takes the raw bytes: decoding chunk by chunk could split a timestamp
pub fn parse_duration(stderr: &[u8]) -> Option<f64> {
    let stderr = String::from_utf8_lossy(stderr);
    let rest = &stderr[stderr.find("Duration:")? + "Duration:".len()..];
    let stamp = rest.split(',').next()?.trim();
    let mut parts = stamp.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

// a still image has no frame at 1 s, so seeking would only force a second run
pub fn first_seek(path: &str) -> Option<f64> {
    match crate::scan::kind_for(Path::new(path)) {
        Some("image") => None,
        _ => Some(1.0),
    }
}

pub fn ffmpeg_args(input: &str, seek: Option<f64>) -> Vec<String> {
    // options are positional: the first -threads limits the decoder, the
    // second the encoder
    let mut a = ["-hide_banner", "-threads", "1"].map(String::from).to_vec();
    if let Some(s) = seek {
        a.extend(["-ss".to_string(), format!("{s:.3}")]);
    }
    a.extend(
        [
            "-i", input, "-frames:v", "1",
            "-vf", &format!("scale={THUMB_WIDTH}:-2"),
            "-threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "pipe:1",
        ]
        .map(String::from),
    );
    a
}

pub fn evict(dir: &Path, cap: u64) -> std::io::Result<u64> {
    // per key: a hit only touches the jpg, so the jpg's age decides for the
    // whole group and its meta is never evicted ahead of it or orphaned
    struct Group {
        age: SystemTime,
        has_main: bool,
        len: u64,
        paths: Vec<PathBuf>,
    }
    let mut groups: HashMap<String, Group> = HashMap::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str());
        if !matches!(ext, Some("jpg" | "meta" | "fail")) {
            continue;
        }
        let is_main = ext != Some("meta");
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(String::from) else {
            continue;
        };
        let md = entry.metadata()?;
        let mtime = md.modified()?;
        let g = groups.entry(stem).or_insert(Group {
            age: mtime,
            has_main: false,
            len: 0,
            paths: Vec::new(),
        });
        if is_main || !g.has_main {
            g.age = mtime;
            g.has_main = g.has_main || is_main;
        }
        g.len += md.len();
        g.paths.push(path);
    }
    let mut total: u64 = groups.values().map(|g| g.len).sum();
    let mut ordered: Vec<Group> = groups.into_values().collect();
    ordered.sort_by_key(|g| g.age);
    let mut freed = 0;
    for g in ordered {
        if total <= cap {
            break;
        }
        for path in &g.paths {
            let len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(path).is_ok() {
                total -= len;
                freed += len;
            }
        }
    }
    Ok(freed)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thumb {
    pub file: String,
    pub duration: Option<f64>,
}

#[cfg(windows)]
fn lower_priority(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, SetPriorityClass, BELOW_NORMAL_PRIORITY_CLASS, PROCESS_SET_INFORMATION,
    };
    // SAFETY: plain win32 calls; the handle is closed before returning
    unsafe {
        let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
        if !h.is_null() {
            SetPriorityClass(h, BELOW_NORMAL_PRIORITY_CLASS);
            CloseHandle(h);
        }
    }
}

// returns (jpeg bytes, stderr bytes)
async fn run_ffmpeg(app: &AppHandle, input: &str, seek: Option<f64>) -> Result<(Vec<u8>, Vec<u8>), String> {
    let (mut rx, child) = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())?
        .set_raw_out(true)
        .args(ffmpeg_args(input, seek))
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    lower_priority(child.pid());
    #[cfg(not(windows))]
    let _ = &child;
    let mut out: Vec<u8> = Vec::new();
    let mut err: Vec<u8> = Vec::new();
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(chunk) => out.extend_from_slice(&chunk),
            CommandEvent::Stderr(chunk) => err.extend_from_slice(&chunk),
            _ => {}
        }
    }
    Ok((out, err))
}

#[tauri::command]
pub async fn thumbnail(app: AppHandle, path: String, size: u64, mtime: u64) -> Result<Option<Thumb>, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("thumbs");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let key = cache_key(&path, size, mtime);
    match lookup(&dir, &key) {
        Cached::Hit { jpg, duration } => {
            return Ok(Some(Thumb { file: jpg.to_string_lossy().into_owned(), duration }));
        }
        Cached::Failed => return Ok(None),
        Cached::Miss => {}
    }
    let seek = first_seek(&path);
    let (mut out, mut err) = run_ffmpeg(&app, &path, seek).await?;
    if out.is_empty() && seek.is_some() {
        (out, err) = run_ffmpeg(&app, &path, None).await?;
    }
    if out.is_empty() {
        let _ = std::fs::write(dir.join(format!("{key}.fail")), b"");
        return Ok(None);
    }
    let jpg = dir.join(format!("{key}.jpg"));
    let tmp = dir.join(format!("{key}.jpg.tmp"));
    std::fs::write(&tmp, &out).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &jpg).map_err(|e| e.to_string())?;
    let duration = parse_duration(&err);
    if let Some(d) = duration {
        let _ = std::fs::write(dir.join(format!("{key}.meta")), d.to_string());
    }
    Ok(Some(Thumb { file: jpg.to_string_lossy().into_owned(), duration }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Duration, SystemTime};

    #[test]
    fn cache_key_is_stable_and_sensitive() {
        let k = cache_key("C:/v/a.mp4", 100, 200);
        assert_eq!(k.len(), 16);
        assert!(k.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(k, cache_key("C:/v/a.mp4", 100, 200));
        assert_ne!(k, cache_key("C:/v/a.mp4", 101, 200));
        assert_ne!(k, cache_key("C:/v/a.mp4", 100, 201));
        assert_eq!(k, "8e5d4a61e8dfcec5");
    }

    #[test]
    fn parse_duration_reads_ffmpeg_header() {
        assert_eq!(parse_duration(b"  Duration: 00:01:02.50, start: 0.000000"), Some(62.5));
        assert_eq!(parse_duration(b"Duration: N/A"), None);
        assert_eq!(parse_duration(b""), None);
    }

    #[test]
    fn parse_duration_reads_a_header_split_across_stderr_chunks() {
        // raw output hands stderr over in arbitrary pieces, as run_ffmpeg collects them
        let mut err: Vec<u8> = Vec::new();
        for chunk in [&b"caf\xc3"[..], b"\xa9  Duration: 00:0", b"1:02.50, start: 0.0"] {
            err.extend_from_slice(chunk);
        }
        assert_eq!(parse_duration(&err), Some(62.5));
    }

    #[test]
    fn first_seek_skips_the_seek_for_pictures() {
        assert_eq!(first_seek("C:/v/a.mp4"), Some(1.0));
        assert_eq!(first_seek("C:/v/a.MKV"), Some(1.0));
        assert_eq!(first_seek("C:/v/shot.png"), None);
        assert_eq!(first_seek("C:/v/shot.JPG"), None);
        assert_eq!(first_seek("C:/v/anim.gif"), None);
    }

    #[test]
    fn ffmpeg_args_seek_first_then_scale() {
        let a = ffmpeg_args("in.mp4", Some(1.0));
        let ss = a.iter().position(|x| x == "-ss").unwrap();
        let i = a.iter().position(|x| x == "-i").unwrap();
        assert!(ss < i);
        // one -threads before -i limits the decoder, one after it the encoder
        let t: Vec<usize> = a.iter().enumerate().filter(|(_, x)| *x == "-threads").map(|(n, _)| n).collect();
        assert_eq!(t.len(), 2);
        assert!(t[0] < i && t[1] > i);
        assert!(t.iter().all(|&n| a[n + 1] == "1"));
        assert!(a.contains(&"scale=320:-2".to_string()));
        assert_eq!(a.last().unwrap(), "pipe:1");
        assert!(!ffmpeg_args("in.mp4", None).contains(&"-ss".to_string()));
    }

    #[test]
    fn lookup_hit_failed_miss() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("k1.jpg"), b"x").unwrap();
        fs::write(d.path().join("k1.meta"), "30.5").unwrap();
        fs::write(d.path().join("k2.fail"), b"").unwrap();
        match lookup(d.path(), "k1") {
            Cached::Hit { jpg, duration } => {
                assert_eq!(jpg, d.path().join("k1.jpg"));
                assert_eq!(duration, Some(30.5));
            }
            _ => panic!("expected hit"),
        }
        assert!(matches!(lookup(d.path(), "k2"), Cached::Failed));
        assert!(matches!(lookup(d.path(), "k3"), Cached::Miss));
    }

    #[test]
    fn evict_removes_oldest_until_under_cap() {
        let d = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        for (i, name) in ["a.jpg", "b.jpg", "c.jpg"].iter().enumerate() {
            let p = d.path().join(name);
            fs::write(&p, vec![0u8; 1000]).unwrap();
            let age = Duration::from_secs(300 - 100 * i as u64);
            fs::File::options().write(true).open(&p).unwrap().set_modified(now - age).unwrap();
        }
        let freed = evict(d.path(), 2000).unwrap();
        assert_eq!(freed, 1000);
        assert!(!d.path().join("a.jpg").exists());
        assert!(d.path().join("b.jpg").exists());
        assert!(d.path().join("c.jpg").exists());
    }

    #[test]
    fn evict_works_per_key_so_meta_follows_its_jpg() {
        let d = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        let set = |name: &str, len: usize, age: u64| {
            let p = d.path().join(name);
            fs::write(&p, vec![0u8; len]).unwrap();
            fs::File::options().write(true).open(&p).unwrap()
                .set_modified(now - Duration::from_secs(age)).unwrap();
        };
        // hot key: fresh jpg, stale meta; cold key: old jpg and meta
        set("hot.meta", 10, 1000);
        set("hot.jpg", 1000, 10);
        set("cold.meta", 10, 500);
        set("cold.jpg", 1000, 500);
        evict(d.path(), 1100).unwrap();
        assert!(d.path().join("hot.jpg").exists());
        assert!(d.path().join("hot.meta").exists());
        assert!(!d.path().join("cold.jpg").exists());
        assert!(!d.path().join("cold.meta").exists());
    }
}
