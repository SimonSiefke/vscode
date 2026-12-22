/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WebContents } from 'electron';
import { validatedIpcMain } from './ipcMain.js';
import { VSBuffer } from '../../../common/buffer.js';
import { Emitter, Event } from '../../../common/event.js';
import { IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { ClientConnectionEvent, IChannelMessagePassingProtocol, IPCServer, StructuredCloneMessage } from '../common/ipc.js';
import { BufferIPCChannels, IElectronIPCChannels, Protocol as ElectronProtocol, StructuredCloneIPCChannels, StructuredCloneProtocol } from '../common/ipc.electron.js';

interface IIPCEvent {
	event: { sender: WebContents };
	message: unknown;
}

function createScopedOnMessageEvent(senderId: number, eventName: string): Event<unknown> {
	const onMessage = Event.fromNodeEventEmitter<IIPCEvent>(validatedIpcMain, eventName, (event, message) => ({ event, message }));
	const onMessageFromSender = Event.filter(onMessage, ({ event }) => event.sender.id === senderId);

	return Event.map(onMessageFromSender, ({ message }) => message);
}

function getOnDidClientConnect(clients: Map<number, IDisposable>, channels: IElectronIPCChannels, createProtocol: (webContents: WebContents, onMessage: Event<unknown>) => IChannelMessagePassingProtocol): Event<ClientConnectionEvent<IChannelMessagePassingProtocol>> {
	const onHello = Event.fromNodeEventEmitter<WebContents>(validatedIpcMain, channels.hello, ({ sender }) => sender);

	return Event.map(onHello, webContents => {
		const id = webContents.id;
		const client = clients.get(id);

		client?.dispose();

		const onDidClientReconnect = new Emitter<void>();
		const reconnectDisposable = toDisposable(() => {
			onDidClientReconnect.fire();
		});
		clients.set(id, reconnectDisposable);

		const onMessage = createScopedOnMessageEvent(id, channels.message);
		const onDidClientDisconnect = Event.any(Event.signal(createScopedOnMessageEvent(id, channels.disconnect)), onDidClientReconnect.event);
		Event.once(onDidClientDisconnect)(() => {
			if (clients.get(id) === reconnectDisposable) {
				clients.delete(id);
			}

			onDidClientReconnect.dispose();
		});
		const protocol = createProtocol(webContents, onMessage);

		return { protocol, onDidClientDisconnect };
	});
}

/**
 * An implementation of `IPCServer` on top of Electron `ipcMain` API.
 */
export class Server extends IPCServer {

	private static readonly Clients = new Map<number, IDisposable>();

	constructor() {
		super(getOnDidClientConnect(Server.Clients, BufferIPCChannels, (webContents, onMessage) => new ElectronProtocol(webContents, Event.map(onMessage, message => message ? VSBuffer.wrap(message as Uint8Array) : message) as Event<VSBuffer>)));
	}
}

/**
 * Like {@link Server}, but over the structured-clone protocol: a separate connection
 * whose channels send and receive structured-cloneable data, see
 * {@link IStructuredCloneMessagePassingProtocol}.
 */
export class StructuredCloneServer extends IPCServer {

	private static readonly Clients = new Map<number, IDisposable>();

	constructor() {
		super(getOnDidClientConnect(StructuredCloneServer.Clients, StructuredCloneIPCChannels, (webContents, onMessage) => new StructuredCloneProtocol(webContents, onMessage as Event<StructuredCloneMessage>)));
	}
}
