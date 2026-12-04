const MAX_TIMEOUT_MS=2147483647;

/** Schedule a session expiry without overflowing Node's timeout range.
 * @param {number} expiry Expiry in milliseconds.
 * @param {Function} expire Operation to run once the clock reaches the expiry.
 * @param {object} options Clock and timer overrides, and `current`: read when the expiry is reached, it returns the session's
 *  latest expiry (a renewed login has moved it later) and the wait continues until then; anything not later expires now.
 * @returns {Function} Cancellation operation.
 */
export function scheduleSessionExpiry(expiry,expire,{now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,current}={}){
 let timer;
 const arm=(callback,delay)=>{timer=setTimer(callback,delay);timer.unref?.();};
 const schedule=()=>{
  let remaining=expiry-now();
  if(remaining<=0&&current){const latest=current();if(Number.isSafeInteger(latest)&&latest>expiry){expiry=latest;remaining=expiry-now();}}
  if(remaining<=0){expire();return;}arm(schedule,Math.min(MAX_TIMEOUT_MS,remaining));
 };
 const remaining=expiry-now();arm(remaining<=0?expire:schedule,remaining<=0?0:Math.min(MAX_TIMEOUT_MS,remaining));return()=>clearTimer(timer);
}
