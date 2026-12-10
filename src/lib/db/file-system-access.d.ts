// What Chromium's File System Access API offers beyond the DOM typings, as picked-folder.ts uses it: the folder picker,
// leave to use a handle, moving a file, and hearing of changes. Each may be missing where the browser lacks it
interface FileSystemHandle {
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
}

interface FileSystemFileHandle {
  move?(to: FileSystemDirectoryHandle, name: string): Promise<void>;
}

interface FileSystemObserverRecord {
  relativePathComponents: string[];
}

declare var showDirectoryPicker: ((o: { mode: 'readwrite'; id: string }) => Promise<FileSystemDirectoryHandle>) | undefined;
declare var FileSystemObserver:
  | (new (fn: (records: FileSystemObserverRecord[]) => void) => { observe(h: FileSystemDirectoryHandle, o: { recursive: boolean }): Promise<void>; disconnect(): void })
  | undefined;
