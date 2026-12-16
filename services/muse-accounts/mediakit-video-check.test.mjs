import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mediaKitVideoMismatch,probeMediaKitVideo} from './mediakit-video-check.mjs';

test('MediaKit allows one frame and operation-specific timestamp rounding',()=>{
 const source={durationSec:10,frames:240};
 for(const [kind,tolerance] of [['erase',0.1],['upscale',0.05]]){
  for(const sign of [-1,1]){
   assert.equal(mediaKitVideoMismatch(kind,source,{durationSec:10+sign*tolerance,frames:240+sign}),undefined);
   assert.equal(mediaKitVideoMismatch(kind,source,{durationSec:10+sign*(tolerance+0.001),frames:240}),'duration');
   assert.equal(mediaKitVideoMismatch(kind,source,{durationSec:10,frames:240+sign*2}),'frames');
  }
 }
});

test('ffprobe counts decoded frames in a stored MP4 and rejects damaged input',async t=>{
 for(const exe of ['ffmpeg','ffprobe'])if(spawnSync(exe,['-version']).error?.code==='ENOENT')return t.skip(exe+' unavailable');
 const clip=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=32x32:rate=10:duration=1','-threads','1','-c:v','mpeg4','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
 assert.equal(clip.status,0);
 const read=bytes=>probeMediaKitVideo({async getObjectStream(key,{maxBytes}){
  assert.equal(key,'fixture');assert.equal(maxBytes,65536);
  return {stream:new Blob([bytes]).stream()};
 }},'fixture',{signal:new AbortController().signal,maxBytes:65536});
 assert.deepEqual(await read(clip.stdout),{durationSec:1,frames:10});
 await assert.rejects(read(clip.stdout.subarray(0,32)));
});
