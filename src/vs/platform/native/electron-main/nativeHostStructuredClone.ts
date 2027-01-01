/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { ProxyChannel, toStructuredCloneBytes } from '../../../base/parts/ipc/common/ipc.js';
import { IOpenEmptyWindowOptions, IOpenWindowOptions, IWindowOpenable } from '../../window/common/window.js';
import { IStructuredCloneOpenWindowOptions, IStructuredCloneWindowOpenable } from '../common/nativeHostService.js';
import { INativeHostMainService } from './nativeHostMainService.js';

/**
 * Returns the service to serve on the structured-clone `nativeHost` channel. It converts
 * what the channel sends and receives: buffers go as `Uint8Array`, `URI` arguments that
 * main uses are revived or parsed, and the payloads of Electron events are dropped.
 * See `NativeHostService` (with `structuredClone`) for the window side.
 */
export function toStructuredCloneNativeHostService(service: INativeHostMainService): INativeHostMainService {
	const toBytes = (buffer: VSBuffer | undefined) => buffer ? toStructuredCloneBytes(buffer.buffer) : undefined;

	return ProxyChannel.withOverrides<INativeHostMainService>(service, {

		// Electron passes event objects that cannot be cloned; nobody reads them
		onDidSuspendOS: Event.map(service.onDidSuspendOS, () => undefined),
		onDidResumeOS: Event.map(service.onDidResumeOS, () => undefined),
		onWillShutdownOS: Event.map(service.onWillShutdownOS, () => undefined),
		onDidLockScreen: Event.map(service.onDidLockScreen, () => undefined),
		onDidUnlockScreen: Event.map(service.onDidUnlockScreen, () => undefined),

		getNativeWindowHandle: async (windowId: number | undefined, targetWindowId: number) => toBytes(await service.getNativeWindowHandle(windowId, targetWindowId)),
		captureAppWindow: async (...args: Parameters<INativeHostMainService['captureAppWindow']>) => toBytes(await service.captureAppWindow(...args)),
		getScreenshot: async (...args: Parameters<INativeHostMainService['getScreenshot']>) => toBytes(await service.getScreenshot(...args)),
		readClipboardBuffer: async (windowId: number | undefined, format: string) => toBytes(await service.readClipboardBuffer(windowId, format)),
		writeClipboardBuffer: (windowId: number | undefined, format: string, bytes: Uint8Array, type?: 'selection' | 'clipboard') => service.writeClipboardBuffer(windowId, format, VSBuffer.wrap(bytes), type),
		writeImage: (windowId: number | undefined, bytes: Uint8Array) => service.writeImage(windowId, VSBuffer.wrap(bytes)),
		uploadFileViaMobileApi: (windowId: number | undefined, token: string, repoId: string, fileName: string, fileBytes: Uint8Array, contentType: string) => service.uploadFileViaMobileApi(windowId, token, repoId, fileName, VSBuffer.wrap(fileBytes), contentType),
		writeElevated: (windowId: number | undefined, source: string, target: string, options?: { unlock?: boolean }) => service.writeElevated(windowId, URI.parse(source), URI.parse(target), options),
		createZipFile: (windowId: number | undefined, zipPath: string, ...rest: unknown[]) => (service.createZipFile as (...args: unknown[]) => Promise<unknown>)(windowId, URI.parse(zipPath), ...rest),
		openWindow: (windowId: number | undefined, arg1?: IOpenEmptyWindowOptions | IStructuredCloneWindowOpenable[], arg2?: IStructuredCloneOpenWindowOptions) => Array.isArray(arg1)
			? service.openWindow(windowId, arg1.map(fromStructuredCloneWindowOpenable), arg2 && fromStructuredCloneOpenWindowOptions(arg2))
			: (service.openWindow as (windowId: number | undefined, options?: IOpenEmptyWindowOptions) => Promise<void>)(windowId, arg1),
	});
}

function fromStructuredCloneWindowOpenable(openable: IStructuredCloneWindowOpenable): IWindowOpenable {
	const { workspaceUri, folderUri, fileUri, ...rest } = openable;
	if (workspaceUri) {
		return { ...rest, workspaceUri: URI.parse(workspaceUri) };
	}
	if (folderUri) {
		return { ...rest, folderUri: URI.parse(folderUri) };
	}
	return { ...rest, fileUri: URI.parse(fileUri!) };
}

function fromStructuredCloneOpenWindowOptions(options: IStructuredCloneOpenWindowOptions): IOpenWindowOptions {
	const { waitMarkerFileURI, chatSessionToOpen, ...rest } = options;
	return {
		...rest,
		waitMarkerFileURI: waitMarkerFileURI !== undefined ? URI.parse(waitMarkerFileURI) : undefined,
		chatSessionToOpen: chatSessionToOpen !== undefined ? URI.parse(chatSessionToOpen) : undefined
	};
}
