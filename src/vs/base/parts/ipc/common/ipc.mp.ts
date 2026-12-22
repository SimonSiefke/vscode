/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../common/buffer.js';
import { Event } from '../../../common/event.js';
import { IDisposable } from '../../../common/lifecycle.js';
import { IMessagePassingProtocol, IPCClient, IStructuredCloneMessagePassingProtocol, StructuredCloneMessage } from './ipc.js';

/**
 * Declare minimal `MessageEvent` and `MessagePort` interfaces here
 * so that this utility can be used both from `browser` and
 * `electron-main` namespace where message ports are available.
 */

export interface MessageEvent {

	/**
	 * For our use we only consider `Uint8Array` a valid data transfer
	 * via message ports because our protocol implementation is buffer based.
	 */
	data: Uint8Array;
}

export interface MessagePort {

	addEventListener(type: 'message', listener: (this: MessagePort, e: MessageEvent) => unknown): void;
	removeEventListener(type: 'message', listener: (this: MessagePort, e: MessageEvent) => unknown): void;

	postMessage(message: Uint8Array): void;

	start(): void;
	close(): void;
}

/**
 * The MessagePort `Protocol` leverages MessagePort style IPC communication
 * for the implementation of the `IMessagePassingProtocol`. That style of API
 * is a simple `onmessage` / `postMessage` pattern.
 */
export class Protocol implements IMessagePassingProtocol {

	readonly onMessage;

	constructor(private port: MessagePort) {
		// A `message` event may carry no (or empty) data (e.g. during
		// connection teardown). An empty frame is never a valid protocol
		// message (the smallest valid frame still has a serialized header),
		// so we must not forward it: doing so makes the channel readers
		// deserialize an `undefined` header and crash. Filter these out at
		// the transport boundary instead.
		const onMessage = Event.fromDOMEventEmitter<VSBuffer>(this.port, 'message', (e: MessageEvent) => e.data ? VSBuffer.wrap(e.data) : VSBuffer.alloc(0));
		this.onMessage = Event.filter(onMessage, data => data.byteLength > 0);
		// we must call start() to ensure messages are flowing
		port.start();
	}

	send(message: VSBuffer): void {
		this.port.postMessage(message.buffer);
	}

	disconnect(): void {
		this.port.close();
	}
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

/**
 * A message port as needed by {@link StructuredCloneProtocol}: it posts any
 * structured-cloneable value.
 */
export interface IStructuredCloneMessagePort {
	addEventListener(type: 'message', listener: (this: IStructuredCloneMessagePort, e: { data: unknown }) => unknown): void;
	removeEventListener(type: 'message', listener: (this: IStructuredCloneMessagePort, e: { data: unknown }) => unknown): void;
	postMessage(message: unknown): void;
	start(): void;
	close(): void;
}

/**
 * Like {@link Protocol}, but posts channel messages as they are: the message
 * port structured-clones them. See `IStructuredCloneMessagePassingProtocol`.
 */
export class StructuredCloneProtocol implements IStructuredCloneMessagePassingProtocol {

	readonly structuredClone = true;
	readonly onMessage: Event<StructuredCloneMessage>;

	constructor(private port: IStructuredCloneMessagePort) {
		// A `message` event may carry no data (e.g. during connection
		// teardown), which is never a channel message
		const onMessage = Event.fromDOMEventEmitter<unknown>(this.port, 'message', (e: { data: unknown }) => e.data);
		this.onMessage = Event.filter(onMessage, data => Array.isArray(data)) as Event<StructuredCloneMessage>;
		// we must call start() to ensure messages are flowing
		port.start();
	}

	/**
	 * Throws when the message cannot be cloned.
	 */
	send(message: StructuredCloneMessage): void {
		this.port.postMessage(message);
	}

	disconnect(): void {
		this.port.close();
	}
}

/**
 * Like {@link Client}, but over the {@link StructuredCloneProtocol}.
 */
export class StructuredCloneClient extends IPCClient implements IDisposable {

	private protocol: StructuredCloneProtocol;

	constructor(port: IStructuredCloneMessagePort, clientId: string) {
		const protocol = new StructuredCloneProtocol(port);
		super(protocol, clientId);

		this.protocol = protocol;
	}

	override dispose(): void {
		this.protocol.disconnect();

		super.dispose();
	}
}
