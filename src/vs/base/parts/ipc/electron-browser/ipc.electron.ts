/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../common/buffer.js';
import { Event } from '../../../common/event.js';
import { IDisposable } from '../../../common/lifecycle.js';
import { IPCClient, StructuredCloneMessage } from '../common/ipc.js';
import { BufferIPCChannels, Protocol as ElectronProtocol, StructuredCloneIPCChannels, StructuredCloneProtocol } from '../common/ipc.electron.js';
import { ipcRenderer } from '../../sandbox/electron-browser/globals.js';

/**
 * An implementation of `IPCClient` on top of Electron `ipcRenderer` IPC communication
 * provided from sandbox globals (via preload script).
 */
export class Client extends IPCClient implements IDisposable {

	private protocol: ElectronProtocol;

	private static createProtocol(): ElectronProtocol {
		const onMessage = Event.fromNodeEventEmitter<VSBuffer>(ipcRenderer, BufferIPCChannels.message, (_, message) => VSBuffer.wrap(message));
		ipcRenderer.send(BufferIPCChannels.hello);

		return new ElectronProtocol(ipcRenderer, onMessage);
	}

	constructor(id: string) {
		const protocol = Client.createProtocol();
		super(protocol, id);

		this.protocol = protocol;
	}

	override dispose(): void {
		this.protocol.disconnect();
		super.dispose();
	}
}

/**
 * Like {@link Client}, but over the structured-clone protocol: a separate connection
 * whose channels send and receive structured-cloneable data, see
 * {@link IStructuredCloneMessagePassingProtocol}.
 */
export class StructuredCloneClient extends IPCClient implements IDisposable {

	private protocol: StructuredCloneProtocol;

	private static createProtocol(): StructuredCloneProtocol {
		const onMessage = Event.fromNodeEventEmitter<StructuredCloneMessage>(ipcRenderer, StructuredCloneIPCChannels.message, (_, message) => message);
		ipcRenderer.send(StructuredCloneIPCChannels.hello);

		return new StructuredCloneProtocol(ipcRenderer, onMessage);
	}

	constructor(id: string) {
		const protocol = StructuredCloneClient.createProtocol();
		super(protocol, id);

		this.protocol = protocol;
	}

	override dispose(): void {
		this.protocol.disconnect();
		super.dispose();
	}
}
