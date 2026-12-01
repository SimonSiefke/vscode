/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../common/event.js';
import { IStructuredCloneMessagePassingProtocol, StructuredCloneMessage } from './ipc.js';

export interface Sender {
	send(channel: string, msg: unknown): void;
}

/**
 * The Electron `Protocol` leverages Electron style IPC communication (`ipcRenderer`, `ipcMain`)
 * for the implementation of the `IMessagePassingProtocol`. That style of API requires a channel
 * name for sending data.
 */
export class Protocol implements IStructuredCloneMessagePassingProtocol {

	readonly type = 'structuredClone';

	constructor(private sender: Sender, readonly onMessage: Event<StructuredCloneMessage>) { }

	/**
	 * Throws when the message cannot be cloned or the other side is gone; the
	 * channel layer falls back to the buffer encoding or drops the message.
	 */
	send(message: StructuredCloneMessage): void {
		this.sender.send('vscode:message', message);
	}

	disconnect(): void {
		this.sender.send('vscode:disconnect', null);
	}
}
