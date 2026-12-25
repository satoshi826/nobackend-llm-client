// The GPU devices that the renderers ask for, so that the page can wait until a frame is done on one: three.js
// does not hand its own out. watchDevices is called before any renderer is made.
const made: GPUDevice[] = [];

export function watchDevices(): void {
  const own = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'requestDevice');
  const ask: unknown = own?.value;
  if (typeof ask !== 'function') throw new Error('This browser gives no GPU devices');
  Object.defineProperty(GPUAdapter.prototype, 'requestDevice', {
    ...own,
    async value(this: GPUAdapter, ...given: unknown[]): Promise<GPUDevice> {
      const device: unknown = await Reflect.apply(ask, this, given);
      if (!(device instanceof GPUDevice)) throw new Error('No GPU device came');
      made.push(device);
      device.addEventListener('uncapturederror', (event) => console.error(`GPU: ${event.error.message}`));
      void device.lost.then(({ reason, message }) => reason !== 'destroyed' && console.error(`The GPU was lost: ${message}`));
      return device;
    }
  });
}

/** What `make` made, with the device that was asked for meanwhile */
export async function withDevice<T>(make: () => Promise<T>): Promise<[T, GPUDevice]> {
  const before = made.length;
  const thing = await make();
  const device = made.at(-1);
  if (!device || made.length === before) throw new Error('The renderer asked for no GPU device');
  return [thing, device];
}
