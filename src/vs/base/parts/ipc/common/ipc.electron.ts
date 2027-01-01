/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../common/buffer.js';
import { Event } from '../../../common/event.js';
import { IMessagePassingProtocol, IStructuredCloneMessagePassingProtocol, StructuredCloneMessage } from './ipc.js';

export interface Sender {
	send(channel: string, msg: unknown): void;
}

/**
 * The Electron IPC channels a connection uses.
 */
export interface IElectronIPCChannels {
	readonly hello: string;
	readonly message: string;
	readonly disconnect: string;
}

export const BufferIPCChannels: IElectronIPCChannels = {
	hello: 'vscode:hello',
	message: 'vscode:message',
	disconnect: 'vscode:disconnect'
};

export const StructuredCloneIPCChannels: IElectronIPCChannels = {
	hello: 'vscode:structuredClone:hello',
	message: 'vscode:structuredClone:message',
	disconnect: 'vscode:structuredClone:disconnect'
};

/**
 * The Electron `Protocol` leverages Electron style IPC communication (`ipcRenderer`, `ipcMain`)
 * for the implementation of the `IMessagePassingProtocol`. That style of API requires a channel
 * name for sending data.
 */
export class Protocol implements IMessagePassingProtocol {

	constructor(private sender: Sender, readonly onMessage: Event<VSBuffer>) { }

	send(message: VSBuffer): void {
		try {
			this.sender.send(BufferIPCChannels.message, message.buffer);
		} catch (e) {
			// systems are going down
		}
	}

	disconnect(): void {
		this.sender.send(BufferIPCChannels.disconnect, null);
	}
}

/**
 * Like {@link Protocol}, but sends channel messages as they are: Electron IPC
 * structured-clones them. Uses its own Electron IPC channels, so it is a
 * separate connection next to the buffer based one.
 */
export class StructuredCloneProtocol implements IStructuredCloneMessagePassingProtocol {

	readonly structuredClone = true;

	constructor(private sender: Sender, readonly onMessage: Event<StructuredCloneMessage>) { }

	/**
	 * Throws when the message cannot be cloned or the other side is gone.
	 */
	send(message: StructuredCloneMessage): void {
		this.sender.send(StructuredCloneIPCChannels.message, message);
	}

	disconnect(): void {
		this.sender.send(StructuredCloneIPCChannels.disconnect, null);
	}
}
