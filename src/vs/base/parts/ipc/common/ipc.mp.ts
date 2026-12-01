/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../common/event.js';
import { IDisposable } from '../../../common/lifecycle.js';
import { IPCClient, IStructuredCloneMessagePassingProtocol, StructuredCloneMessage } from './ipc.js';

/**
 * Declare minimal `MessageEvent` and `MessagePort` interfaces here
 * so that this utility can be used both from `browser` and
 * `electron-main` namespace where message ports are available.
 */

export interface MessageEvent {

	/**
	 * Channel messages are structured-cloned by the message port.
	 */
	data: StructuredCloneMessage | undefined | null;
}

export interface MessagePort {

	addEventListener(type: 'message', listener: (this: MessagePort, e: MessageEvent) => unknown): void;
	removeEventListener(type: 'message', listener: (this: MessagePort, e: MessageEvent) => unknown): void;

	postMessage(message: StructuredCloneMessage): void;

	start(): void;
	close(): void;
}

/**
 * The MessagePort `Protocol` leverages MessagePort style IPC communication
 * for the implementation of the `IMessagePassingProtocol`. That style of API
 * is a simple `onmessage` / `postMessage` pattern.
 */
export class Protocol implements IStructuredCloneMessagePassingProtocol {

	readonly type = 'structuredClone';
	readonly onMessage: Event<StructuredCloneMessage>;

	constructor(private port: MessagePort) {
		// A `message` event may carry no (or empty) data (e.g. during
		// connection teardown). That is never a valid protocol message, so
		// we must not forward it: doing so makes the channel readers read
		// an `undefined` header and crash. Filter these out at the
		// transport boundary instead.
		const onMessage = Event.fromDOMEventEmitter<StructuredCloneMessage | undefined | null>(this.port, 'message', (e: MessageEvent) => e.data);
		this.onMessage = Event.filter(onMessage, isStructuredCloneMessage);
		// we must call start() to ensure messages are flowing
		port.start();
	}

	send(message: StructuredCloneMessage): void {
		this.port.postMessage(message);
	}

	disconnect(): void {
		this.port.close();
	}
}

export function isStructuredCloneMessage(data: StructuredCloneMessage | undefined | null): data is StructuredCloneMessage {
	return Array.isArray(data) || (data instanceof Uint8Array && data.byteLength > 0);
}

/**
 * An implementation of a `IPCClient` on top of MessagePort style IPC communication.
 */
export class Client extends IPCClient implements IDisposable {

	private protocol: Protocol;

	constructor(port: MessagePort, clientId: string) {
		const protocol = new Protocol(port);
		super(protocol, clientId);

		this.protocol = protocol;
	}

	override dispose(): void {
		this.protocol.disconnect();

		super.dispose();
	}
}
