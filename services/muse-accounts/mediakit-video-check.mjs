/** Verify stored MediaKit results against the first video stream of their sources. */
import {execFile} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';

const run=promisify(execFile);
const CHECK_TIMEOUT_MS=60_000;
// MOV/MP4 timestamps can differ slightly between encoders even when the frames line up.
const DURATION_TOLERANCE_SEC={erase:0.1,upscale:0.05};
const FRAME_TOLERANCE=1;

/**
 * Download a bounded object to a private temporary file and count decoded frames.
 * @param {object} tos Authenticated object-storage client.
 * @param {string} key Source or result object key.
 * @param {object} options `{maxBytes, signal}`: read limit and gateway shutdown signal.
 * @returns {Promise<{durationSec:number,frames:number}>} Measured first-video-stream length and frame count.
 * @throws {Error} The object cannot be read, decoded or measured.
 */
export async function probeMediaKitVideo(tos,key,{maxBytes,signal,ffprobe='ffprobe'}){
 const work=await mkdtemp(join(tmpdir(),'muse-mediakit-'));
 const file=join(work,'video.mp4');
 const timeout=AbortSignal.any([signal,AbortSignal.timeout(CHECK_TIMEOUT_MS)]);
 try{
  timeout.throwIfAborted();
  const {stream}=await tos.getObjectStream(key,{maxBytes});
  await pipeline(Readable.fromWeb(stream),createWriteStream(file,{flags:'wx',mode:0o600}),{signal:timeout});
  // The MOV demuxer covers both accepted containers. External MOV data references are disabled.
  const {stdout,stderr}=await run(ffprobe,['-v','error','-protocol_whitelist','file','-f','mov','-enable_drefs','0','-threads','1',
   '-select_streams','V:0','-count_frames','-show_entries','stream=duration,nb_read_frames','-of','json',file],
   {signal:timeout,timeout:CHECK_TIMEOUT_MS,maxBuffer:64*1024,windowsHide:true});
  if(stderr.trim())throw Error('Could not decode video stream');
  const streamInfo=JSON.parse(stdout).streams?.[0];
  const durationSec=Number(streamInfo?.duration),frames=Number(streamInfo?.nb_read_frames);
  if(!Number.isFinite(durationSec)||durationSec<=0||!Number.isSafeInteger(frames)||frames<=0)throw Error('Missing video stream duration or frame count');
  return {durationSec,frames};
 }finally{await rm(work,{recursive:true,force:true});}
}

/**
 * Compare the decoded video streams using Jingliu's duration and frame tolerances.
 * @param {'erase'|'upscale'} kind MediaKit operation.
 * @param {{durationSec:number,frames:number}} source Measured original video.
 * @param {{durationSec:number,frames:number}} result Measured output video.
 * @returns {'duration'|'frames'|undefined} Failed check, if any.
 */
export function mediaKitVideoMismatch(kind,source,result){
 if(Math.abs(source.durationSec-result.durationSec)>DURATION_TOLERANCE_SEC[kind]+1e-9)return 'duration';
 if(Math.abs(source.frames-result.frames)>FRAME_TOLERANCE)return 'frames';
 return undefined;
}
