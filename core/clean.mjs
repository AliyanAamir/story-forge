// Strip a finished file of everything that says how it was made: container tags (encoder, creation time,
// title, comments, chapters), per-stream tags and handler names, and the encoder's own note inside the video
// stream (x264/x265 write their name and settings into SEI units). The video is copied, never re-encoded;
// AAC audio is re-encoded once at its own bitrate because the encoder signs the audio itself.
import fs from 'node:fs';
import path from 'node:path';
import {ff} from './project.mjs';

// SEI NAL units: H.264 type 6, HEVC prefix/suffix 39 and 40
const SEI = {h264: 'filter_units=remove_types=6', hevc: 'filter_units=remove_types=39|40'};

export async function cleanMetadata(file, {out} = {}) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.gif') return file; // GIFs carry no metadata worth removing
  const dest = out ?? file;
  const tmp = path.join(path.dirname(dest), `.clean-${Date.now()}${ext}`);
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', file]);
  const streams = JSON.parse(stdout).streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const args = ['-y', '-v', 'error', '-i', file, '-map', '0:v?', '-map', '0:a?', '-c', 'copy',
    '-map_metadata', '-1', '-map_metadata:s:v', '-1', '-map_metadata:s:a', '-1', '-map_chapters', '-1', '-metadata:s:v', 'encoder=', '-metadata:s:a', 'encoder=', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact'];
  if (video && SEI[video.codec_name]) args.push('-bsf:v', SEI[video.codec_name]);
  // ffmpeg's AAC encoder writes its name into the audio itself: re-encode just the audio, cleanly (video stays copied)
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (audio?.codec_name === 'aac') args.push('-c:a', 'aac', '-b:a', `${Math.max(128, Math.round((Number(audio.bit_rate) || 192000) / 1000))}k`);
  if (ext === '.mp4' || ext === '.mov' || ext === '.m4v') {
    // plain handler names like a phone or camera writes, and the index up front for fast start
    args.push('-metadata:s:v', 'handler_name=VideoHandler', '-metadata:s:a', 'handler_name=SoundHandler', '-movflags', '+faststart');
  }
  if (ext === '.mp3') args.push('-id3v2_version', '0', '-write_xing', '0');
  args.push(tmp);
  try {
    await ff('ffmpeg', args, {timeout: 10 * 60 * 1000});
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, {force: true});
    throw new Error(`Could not clean the metadata: ${String(e?.stderr || e?.message || e).trim().split('\n').pop()}`);
  }
  return dest;
}

// What a file still says about itself: container and stream tags, and any encoder note in the video stream.
export async function metadataOf(file) {
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(stdout);
  const tags = {...(info.format?.tags ?? {})};
  for (const s of info.streams ?? []) for (const [k, v] of Object.entries(s.tags ?? {})) tags[`${s.codec_type}.${k}`] = v;
  const head = fs.readFileSync(file).subarray(0, 4 * 1024 * 1024).toString('latin1');
  const notes = ['x264', 'x265', 'Lavf', 'Lavc', 'Remotion', 'Google', 'c2pa', 'jumbf'].filter((w) => head.includes(w));
  return {tags, notes};
}
