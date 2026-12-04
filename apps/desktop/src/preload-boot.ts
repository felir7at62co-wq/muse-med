/** Isolated read-only bridge for the shell-owned boot scene. */
import { contextBridge, ipcRenderer } from 'electron'
import { BOOT_SCENE_IPC, type BootSceneApi, type BootSceneView } from './boot-scene.ts'

const api: BootSceneApi = {
  status: () => ipcRenderer.invoke(BOOT_SCENE_IPC.status) as Promise<BootSceneView | null>,
  finished: () => ipcRenderer.invoke(BOOT_SCENE_IPC.finished) as Promise<void>,
  subscribe: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, view: BootSceneView): void => { listener(view) }
    ipcRenderer.on(BOOT_SCENE_IPC.changed, receive)
    return () => { ipcRenderer.removeListener(BOOT_SCENE_IPC.changed, receive) }
  },
}
if (location.href === 'dsh-app://shell/boot.html') contextBridge.exposeInMainWorld('dshBootScene', api)
