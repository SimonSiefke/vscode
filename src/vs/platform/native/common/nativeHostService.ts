/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { URI } from '../../../base/common/uri.js';
import { ProxyChannel, toStructuredCloneBytes } from '../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../ipc/common/mainProcessService.js';
import { IOpenEmptyWindowOptions, IOpenedAuxiliaryWindow, IOpenedMainWindow, IOpenWindowOptions, isFolderToOpen, isOpenedAuxiliaryWindow, isWorkspaceToOpen, IWindowOpenable } from '../../window/common/window.js';
import { reviveIdentifier } from '../../workspace/common/workspace.js';
import { INativeHostService } from './native.js';

// @ts-expect-error: interface is implemented via proxy
export class NativeHostService implements INativeHostService {

	declare readonly _serviceBrand: undefined;

	/**
	 * @param structuredClone whether to use the structured-clone connection to the main
	 * process (windows only, see `IMainProcessService.getStructuredCloneChannel`).
	 */
	constructor(
		readonly windowId: number,
		@IMainProcessService mainProcessService: IMainProcessService,
		structuredClone = false
	) {
		const options: ProxyChannel.ICreateProxyServiceOptions = {
			context: windowId,
			properties: (() => {
				const properties = new Map<string, unknown>();
				properties.set('windowId', windowId);

				return properties;
			})()
		};

		if (!structuredClone) {
			return ProxyChannel.toService<INativeHostService>(mainProcessService.getChannel('nativeHost'), options);
		}

		const service = ProxyChannel.toService<INativeHostService>(mainProcessService.getStructuredCloneChannel('nativeHost'), { ...options, disableMarshalling: true });
		return toStructuredCloneNativeHostClient(service);
	}
}

/**
 * An `IWindowOpenable` as sent over the structured-clone `nativeHost` channel.
 */
export interface IStructuredCloneWindowOpenable {
	readonly label?: string;
	readonly workspaceUri?: string;
	readonly folderUri?: string;
	readonly fileUri?: string;
}

/**
 * `IOpenWindowOptions` as sent over the structured-clone `nativeHost` channel.
 */
export type IStructuredCloneOpenWindowOptions = Omit<IOpenWindowOptions, 'waitMarkerFileURI' | 'chatSessionToOpen'> & {
	readonly waitMarkerFileURI?: string;
	readonly chatSessionToOpen?: string;
};

function toStructuredCloneWindowOpenable(openable: IWindowOpenable): IStructuredCloneWindowOpenable {
	if (isWorkspaceToOpen(openable)) {
		return { label: openable.label, workspaceUri: openable.workspaceUri.toString() };
	}
	if (isFolderToOpen(openable)) {
		return { label: openable.label, folderUri: openable.folderUri.toString() };
	}
	return { label: openable.label, fileUri: openable.fileUri.toString() };
}

function toStructuredCloneOpenWindowOptions(options: IOpenWindowOptions): IStructuredCloneOpenWindowOptions {
	const { waitMarkerFileURI, chatSessionToOpen, ...rest } = options;
	return { ...rest, waitMarkerFileURI: waitMarkerFileURI?.toString(), chatSessionToOpen: chatSessionToOpen?.toString() };
}

/**
 * Converts what the structured-clone `nativeHost` channel sends and receives: buffers go
 * as `Uint8Array`, `URI`s as strings, and `URI`s in results are revived.
 * See `toStructuredCloneNativeHostService` for the main process side.
 */
function toStructuredCloneNativeHostClient(service: INativeHostService): INativeHostService {
	const raw = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
	const toBuffer = (bytes: unknown) => bytes instanceof Uint8Array ? VSBuffer.wrap(bytes) : undefined;

	return ProxyChannel.withOverrides<INativeHostService>(service, {
		getWindows: async (options: { includeAuxiliaryWindows: boolean }) => {
			const windows = await raw.getWindows(options) as Array<IOpenedMainWindow | IOpenedAuxiliaryWindow>;
			return windows.map(window => isOpenedAuxiliaryWindow(window) ? window : { ...window, workspace: reviveIdentifier(window.workspace), iconPath: URI.revive(window.iconPath) });
		},
		getNativeWindowHandle: async (windowId: number) => toBuffer(await raw.getNativeWindowHandle(windowId)),
		captureAppWindow: async (...args: unknown[]) => toBuffer(await raw.captureAppWindow(...args)),
		getScreenshot: async (...args: unknown[]) => toBuffer(await raw.getScreenshot(...args)),
		readClipboardBuffer: async (format: string) => toBuffer(await raw.readClipboardBuffer(format)) ?? VSBuffer.alloc(0),
		writeClipboardBuffer: (format: string, buffer: VSBuffer, type?: 'selection' | 'clipboard') => raw.writeClipboardBuffer(format, toStructuredCloneBytes(buffer.buffer), type),
		writeImage: (data: VSBuffer) => raw.writeImage(toStructuredCloneBytes(data.buffer)),
		uploadFileViaMobileApi: (token: string, repoId: string, fileName: string, fileBytes: VSBuffer, contentType: string) => raw.uploadFileViaMobileApi(token, repoId, fileName, toStructuredCloneBytes(fileBytes.buffer), contentType),
		openWindow: (arg1?: IOpenEmptyWindowOptions | IWindowOpenable[], arg2?: IOpenWindowOptions) => Array.isArray(arg1)
			? raw.openWindow(arg1.map(toStructuredCloneWindowOpenable), arg2 && toStructuredCloneOpenWindowOptions(arg2))
			: raw.openWindow(arg1),
		writeElevated: (source: URI, target: URI, options?: { unlock?: boolean }) => raw.writeElevated(source.toString(), target.toString(), options),
		createZipFile: (zipPath: URI, ...rest: unknown[]) => raw.createZipFile(zipPath.toString(), ...rest),
		// Main only reads these fields. Others (like preconditions) are class instances or contain functions.
		updateTouchBar: (items: { id: string; title: unknown; icon?: unknown }[][]) => raw.updateTouchBar(items.map(group => group.map(({ id, title, icon }) => ({ id, title, icon })))),
	});
}
