// A device that is lost (the driver gave up, the GPU's process ended) answers nothing more, or fails what waits on it
// with whatever the browser says of that call. What waits on one here ends with GpuLost, so its caller can tell a GPU
// that may go again from a scene the GPU does not take.
export class GpuLost extends Error {
  // (it is told by its name where the class is not at hand: sandbox/view-3d.js)
  override name = 'GpuLost';
}

/** How long a failure waits for the device to be said to be lost, in ms: a call may fail before that is said */
const SAID_WITHIN = 200;

/** Work on a device, ended with GpuLost once the device is lost */
export function aliveOn(device: Pick<GPUDevice, 'lost'>): <T>(work: Promise<T>) => Promise<T> {
  // (the first line: what follows it names places in the browser's code)
  const lost = device.lost.then(({ message }) => Promise.reject(new GpuLost(`The GPU was lost${message ? `: ${message.split('\n')[0]}` : ''}`)));
  lost.catch(() => {});
  const failed = async (e: unknown) => {
    await Promise.race([lost, new Promise((resolve) => setTimeout(resolve, SAID_WITHIN))]);
    throw e;
  };
  return (work) => Promise.race([work.catch(failed), lost]);
}
