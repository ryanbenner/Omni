use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};

// some instant-replay saves open with seconds of random bytes in place of the
// video: every frame keeps a valid size, but its contents aren't h.264. the
// webview stops on the first such frame while other players skip ahead, so
// find where the clean video resumes and let playback start there

struct Track {
    timescale: u32,
    len_size: usize,
    sizes: Vec<u32>,
    offsets: Vec<u64>,
    // decode time of each sample, in timescale units
    times: Vec<u64>,
    // composition offset per sample (b-frame reorder), zero when absent
    cts: Vec<i64>,
    // samples flagged as keyframes, 0-based; none means every sample is one
    sync: Option<Vec<usize>>,
    // where the first edit starts in media time
    edit_start: i64,
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

// child boxes of an in-memory box payload, as (type, payload)
fn children(b: &[u8]) -> Vec<(&[u8], &[u8])> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos + 8 <= b.len() {
        let Some(size) = be32(b, pos) else { break };
        let typ = &b[pos + 4..pos + 8];
        let (size, head) = match size {
            0 => ((b.len() - pos) as u64, 8),
            1 => match be64(b, pos + 8) {
                Some(s) => (s, 16),
                None => break,
            },
            s => (s as u64, 8),
        };
        let end = pos as u64 + size;
        if size < head as u64 || end > b.len() as u64 {
            break;
        }
        out.push((typ, &b[pos + head..end as usize]));
        pos = end as usize;
    }
    out
}

fn child<'a>(b: &'a [u8], typ: &[u8]) -> Option<&'a [u8]> {
    children(b).into_iter().find(|(t, _)| *t == typ).map(|(_, p)| p)
}

fn path<'a>(b: &'a [u8], types: &[&[u8]]) -> Option<&'a [u8]> {
    types.iter().try_fold(b, |cur, t| child(cur, t))
}

// full boxes start with version and flags; tables follow a u32 entry count
fn table(b: &[u8], width: usize) -> Option<(usize, &[u8])> {
    let n = be32(b, 4)? as usize;
    let rows = b.get(8..8 + n.checked_mul(width)?)?;
    Some((n, rows))
}

fn read_moov(f: &mut File) -> io::Result<Option<Vec<u8>>> {
    let total = f.seek(SeekFrom::End(0))?;
    let mut pos = 0u64;
    while pos + 8 <= total {
        f.seek(SeekFrom::Start(pos))?;
        let mut h = [0u8; 16];
        f.read_exact(&mut h[..8])?;
        let mut size = u32::from_be_bytes(h[..4].try_into().unwrap()) as u64;
        let mut head = 8;
        if size == 1 {
            f.read_exact(&mut h[8..])?;
            size = u64::from_be_bytes(h[8..].try_into().unwrap());
            head = 16;
        } else if size == 0 {
            size = total - pos;
        }
        if size < head {
            return Ok(None);
        }
        if &h[4..8] == b"moov" {
            let mut buf = vec![0u8; (size - head) as usize];
            f.read_exact(&mut buf)?;
            return Ok(Some(buf));
        }
        pos += size;
    }
    Ok(None)
}

fn video_track(moov: &[u8]) -> Option<Track> {
    let trak = children(moov).into_iter().find_map(|(t, p)| {
        let vide = t == b"trak"
            && path(p, &[b"mdia", b"hdlr"]).and_then(|h| h.get(8..12)) == Some(b"vide");
        vide.then_some(p)
    })?;
    let mdia = child(trak, b"mdia")?;
    let mdhd = child(mdia, b"mdhd")?;
    let timescale = if mdhd.first()? == &1 { be32(mdhd, 20)? } else { be32(mdhd, 12)? };
    let stbl = path(mdia, &[b"minf", b"stbl"])?;

    // only length-prefixed h.264 is checked; anything else isn't this failure
    let stsd = child(stbl, b"stsd")?;
    let (entry_type, entry) = children(stsd.get(8..)?).into_iter().next()?;
    if entry_type != b"avc1" && entry_type != b"avc3" {
        return None;
    }
    let avcc = child(entry.get(78..)?, b"avcC")?;
    let len_size = (avcc.get(4)? & 3) as usize + 1;

    let stsz = child(stbl, b"stsz")?;
    let fixed = be32(stsz, 4)?;
    let count = be32(stsz, 8)? as usize;
    let sizes: Vec<u32> = if fixed != 0 {
        vec![fixed; count]
    } else {
        let rows = stsz.get(12..12 + count.checked_mul(4)?)?;
        rows.chunks_exact(4).map(|c| u32::from_be_bytes(c.try_into().unwrap())).collect()
    };

    let chunks: Vec<u64> = if let Some(co64) = child(stbl, b"co64") {
        let (_, rows) = table(co64, 8)?;
        rows.chunks_exact(8).map(|c| u64::from_be_bytes(c.try_into().unwrap())).collect()
    } else {
        let (_, rows) = table(child(stbl, b"stco")?, 4)?;
        rows.chunks_exact(4).map(|c| u32::from_be_bytes(c.try_into().unwrap()) as u64).collect()
    };
    let (_, stsc) = table(child(stbl, b"stsc")?, 12)?;
    let runs: Vec<(usize, usize)> = stsc
        .chunks_exact(12)
        .map(|c| (be32(c, 0).unwrap() as usize, be32(c, 4).unwrap() as usize))
        .collect();
    let mut offsets = Vec::with_capacity(count);
    for (ci, &start) in chunks.iter().enumerate() {
        let per = runs.iter().rev().find(|(first, _)| *first <= ci + 1)?.1;
        let mut at = start;
        for _ in 0..per {
            let Some(&size) = sizes.get(offsets.len()) else { break };
            offsets.push(at);
            at += size as u64;
        }
    }
    if offsets.len() != count {
        return None;
    }

    let (_, stts) = table(child(stbl, b"stts")?, 8)?;
    let mut times = Vec::with_capacity(count);
    let mut t = 0u64;
    for row in stts.chunks_exact(8) {
        for _ in 0..be32(row, 0)? {
            times.push(t);
            t += be32(row, 4)? as u64;
        }
    }
    times.resize(count, t);

    let mut cts = vec![0i64; count];
    if let Some((_, rows)) = child(stbl, b"ctts").and_then(|b| table(b, 8)) {
        let mut i = 0;
        for row in rows.chunks_exact(8) {
            // version 1 offsets are signed; version 0 writers rarely exceed i32 either
            let off = be32(row, 4)? as i32 as i64;
            for _ in 0..be32(row, 0)? {
                if let Some(c) = cts.get_mut(i) {
                    *c = off;
                }
                i += 1;
            }
        }
    }

    let sync = child(stbl, b"stss").and_then(|b| table(b, 4)).map(|(_, rows)| {
        rows.chunks_exact(4)
            .map(|c| (u32::from_be_bytes(c.try_into().unwrap()) as usize).saturating_sub(1))
            .collect()
    });

    let edit_start = path(trak, &[b"edts", b"elst"])
        .and_then(|elst| {
            let v1 = elst.first()? == &1;
            let entries = be32(elst, 4)?;
            let w = if v1 { 20 } else { 12 };
            // a leading empty edit (media_time -1) delays the track instead
            (0..entries as usize).find_map(|k| {
                let at = 8 + k * w;
                let mt = if v1 {
                    be64(elst, at + 8)? as i64
                } else {
                    be32(elst, at + 4)? as i32 as i64
                };
                (mt >= 0).then_some(mt)
            })
        })
        .unwrap_or(0);

    Some(Track { timescale, len_size, sizes, offsets, times, cts, sync, edit_start })
}

// whether a sample's bytes walk as h.264 nal units with a slice that starts a picture
fn sample_ok(f: &mut File, off: u64, size: u32, len_size: usize, keyframe: bool) -> io::Result<bool> {
    let size = size as u64;
    let mut pos = 0u64;
    let mut slice_seen = false;
    for _ in 0..64 {
        if pos == size {
            return Ok(slice_seen);
        }
        if pos + len_size as u64 + 2 > size {
            return Ok(false);
        }
        f.seek(SeekFrom::Start(off + pos))?;
        let mut h = [0u8; 6];
        f.read_exact(&mut h[..len_size + 2])?;
        let len = h[..len_size].iter().fold(0u64, |a, &b| (a << 8) | b as u64);
        let header = h[len_size];
        let kind = header & 0x1f;
        // forbidden bit set, or a type h.264 high profile never writes
        if len < 2 || pos + len_size as u64 + len > size || header & 0x80 != 0 || !(1..=12).contains(&kind) {
            return Ok(false);
        }
        if (kind == 1 || kind == 5) && !slice_seen {
            // an idr is always a keyframe and always a reference
            if keyframe != (kind == 5) || (kind == 5 && header & 0x60 == 0) {
                return Ok(false);
            }
            // first_mb_in_slice is ue(v); the opening slice of a picture is 0, a lone 1 bit
            if h[len_size + 1] & 0x80 == 0 {
                return Ok(false);
            }
            slice_seen = true;
        }
        pos += len_size as u64 + len;
    }
    Ok(false)
}

// junk passes sample_ok by chance about once in 60 frames, so this many good
// ones in a row means the junk is over and the rest of the file needn't be read
const CLEAN_RUN: usize = 90;

/// seconds into the clip where clean video starts, when its opening frames are junk
pub fn find_clean_start(path: &str) -> io::Result<Option<f64>> {
    let mut f = File::open(path)?;
    let Some(moov) = read_moov(&mut f)? else { return Ok(None) };
    let Some(t) = video_track(&moov) else { return Ok(None) };
    let n = t.sizes.len();
    let is_key = |i: usize| t.sync.as_ref().map_or(true, |s| s.binary_search(&i).is_ok());
    let mut last_bad = None;
    let mut good_run = 0;
    for i in 0..n {
        if !sample_ok(&mut f, t.offsets[i], t.sizes[i], t.len_size, is_key(i))? {
            last_bad = Some(i);
            good_run = 0;
        } else if i == 0 {
            // a clean opening frame: whatever broke playback, it isn't a junk start
            return Ok(None);
        } else {
            good_run += 1;
            if good_run == CLEAN_RUN {
                break;
            }
        }
    }
    let Some(last_bad) = last_bad else { return Ok(None) };
    let Some(k) = (last_bad + 1..n).find(|&i| is_key(i)) else { return Ok(None) };
    let pts = t.times[k] as i64 + t.cts[k] - t.edit_start;
    let secs = pts.max(0) as f64 / t.timescale as f64;
    // round up past the keyframe so the webview's seek can't land on the junk one before it
    Ok(Some(((secs * 1000.0).ceil() + 1.0) / 1000.0))
}

#[tauri::command]
pub async fn clean_start(path: String) -> Result<Option<f64>, String> {
    tauri::async_runtime::spawn_blocking(move || find_clean_start(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn bx(typ: &[u8], body: &[u8]) -> Vec<u8> {
        let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(typ);
        v.extend_from_slice(body);
        v
    }

    fn full(typ: &[u8], body: &[u8]) -> Vec<u8> {
        let mut b = vec![0u8; 4];
        b.extend_from_slice(body);
        bx(typ, &b)
    }

    fn u32s(vals: &[u32]) -> Vec<u8> {
        vals.iter().flat_map(|v| v.to_be_bytes()).collect()
    }

    // one 4-byte-length nal: header byte, then a slice whose first_mb_in_slice is 0
    fn nal(header: u8, payload_len: usize) -> Vec<u8> {
        let mut v = ((payload_len + 1) as u32).to_be_bytes().to_vec();
        v.push(header);
        v.push(0x88);
        v.extend(std::iter::repeat(0x5a).take(payload_len - 1));
        v
    }

    fn junk(len: usize, seed: u8) -> Vec<u8> {
        // valid length prefix, nonsense type byte (27) as seen in the broken clips
        let mut v = ((len + 1) as u32).to_be_bytes().to_vec();
        v.push(0x7b);
        v.extend((0..len).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)));
        v
    }

    // a 30fps clip of `samples`, keyframe every 10, timescale 90k, samples one per chunk
    fn write_clip(samples: &[Vec<u8>], ctts: Option<u32>, elst: Option<u32>) -> tempfile::NamedTempFile {
        let ftyp = bx(b"ftyp", b"isomisom");
        let mdat_body: Vec<u8> = samples.concat();
        let mdat = bx(b"mdat", &mdat_body);
        let mut off = (ftyp.len() + 8) as u32;
        let mut chunk_offs = vec![];
        for s in samples {
            chunk_offs.push(off);
            off += s.len() as u32;
        }
        let n = samples.len() as u32;
        let keys: Vec<u32> = (0..n).filter(|i| i % 10 == 0).map(|i| i + 1).collect();

        let mut avc1 = vec![0u8; 78];
        avc1.extend(bx(b"avcC", &[1, 0x64, 0, 0x32, 0xff, 0xe0, 0]));
        let mut stsd_body = u32s(&[1]);
        stsd_body.extend(bx(b"avc1", &avc1));
        let mut stbl = full(b"stsd", &stsd_body);
        stbl.extend(full(b"stts", &u32s(&[1, n, 3000])));
        if let Some(c) = ctts {
            stbl.extend(full(b"ctts", &u32s(&[1, n, c])));
        }
        let mut stss = u32s(&[keys.len() as u32]);
        stss.extend(u32s(&keys));
        stbl.extend(full(b"stss", &stss));
        let mut stsz = u32s(&[0, n]);
        stsz.extend(u32s(&samples.iter().map(|s| s.len() as u32).collect::<Vec<_>>()));
        stbl.extend(full(b"stsz", &stsz));
        stbl.extend(full(b"stsc", &u32s(&[1, 1, 1, 1])));
        let mut stco = u32s(&[n]);
        stco.extend(u32s(&chunk_offs));
        stbl.extend(full(b"stco", &stco));

        let minf = bx(b"minf", &bx(b"stbl", &stbl));
        let mut mdia = full(b"mdhd", &u32s(&[0, 0, 90000, n * 3000, 0]));
        mdia.extend(full(b"hdlr", &[0, 0, 0, 0, b'v', b'i', b'd', b'e', 0, 0, 0, 0]));
        mdia.extend(minf);
        let mut trak = vec![];
        if let Some(mt) = elst {
            trak.extend(bx(b"edts", &full(b"elst", &u32s(&[1, n * 3000, mt, 0x10000]))));
        }
        trak.extend(bx(b"mdia", &mdia));
        let moov = bx(b"moov", &bx(b"trak", &trak));

        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(&[ftyp, mdat, moov].concat()).unwrap();
        file
    }

    fn good(i: usize) -> Vec<u8> {
        if i % 10 == 0 {
            // keyframe: sps, pps, idr
            [nal(0x67, 8), nal(0x68, 3), nal(0x65, 200)].concat()
        } else {
            nal(0x41, 60)
        }
    }

    fn start_of(f: &tempfile::NamedTempFile) -> Option<f64> {
        find_clean_start(f.path().to_str().unwrap()).unwrap()
    }

    fn assert_close(got: Option<f64>, want: f64) {
        let got = got.expect("expected a clean start");
        assert!((got - want).abs() < 1e-9, "got {got}, want {want}");
    }

    #[test]
    fn clean_clip_has_no_clean_start() {
        let samples: Vec<_> = (0..40).map(good).collect();
        assert_eq!(start_of(&write_clip(&samples, None, None)), None);
    }

    #[test]
    fn junk_opening_starts_at_the_next_keyframe_after_it() {
        // 0..=22 junk except a chance-good frame at 7; keyframes at 0,10,20,30
        let samples: Vec<_> = (0..40)
            .map(|i| if i <= 22 && i != 7 { junk(90, i as u8) } else { good(i) })
            .collect();
        // keyframe 30 sits at 30 * 3000 / 90000 = 1.0s
        assert_close(start_of(&write_clip(&samples, None, None)), 1.001);
    }

    #[test]
    fn damage_after_a_long_clean_run_is_left_alone() {
        let samples: Vec<_> = (0..200)
            .map(|i| if i <= 22 || (150..=160).contains(&i) { junk(90, i as u8) } else { good(i) })
            .collect();
        assert_close(start_of(&write_clip(&samples, None, None)), 1.001);
    }

    #[test]
    fn a_clean_first_frame_means_some_other_failure() {
        let samples: Vec<_> = (0..40)
            .map(|i| if (12..15).contains(&i) { junk(90, i as u8) } else { good(i) })
            .collect();
        assert_eq!(start_of(&write_clip(&samples, None, None)), None);
    }

    #[test]
    fn junk_with_no_keyframe_after_has_nowhere_to_start() {
        let samples: Vec<_> = (0..40)
            .map(|i| if i <= 31 { junk(90, i as u8) } else { good(i) })
            .collect();
        assert_eq!(start_of(&write_clip(&samples, None, None)), None);
    }

    #[test]
    fn a_non_idr_slice_in_a_keyframe_slot_is_junk() {
        let mut samples: Vec<_> = (0..40).map(good).collect();
        samples[0] = nal(0x41, 60);
        // keyframe 10 at 1/3s, rounded up to the ms plus 1ms
        assert_close(start_of(&write_clip(&samples, None, None)), 0.335);
    }

    #[test]
    fn presentation_offsets_shift_the_start() {
        let samples: Vec<_> = (0..40)
            .map(|i| if i <= 5 { junk(90, i as u8) } else { good(i) })
            .collect();
        // keyframe 10 decodes at 30000; +6000 reorder delay, -6000 edit = 30000 -> 0.3333s
        assert_close(start_of(&write_clip(&samples, Some(6000), Some(6000))), 0.335);
        // reorder delay alone: 36000 -> 0.4s
        assert_close(start_of(&write_clip(&samples, Some(6000), None)), 0.401);
    }
}
