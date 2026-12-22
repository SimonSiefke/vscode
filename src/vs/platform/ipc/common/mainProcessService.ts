/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChannel, IPCServer, IServerChannel, StaticRouter } from '../../../base/parts/ipc/common/ipc.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IRemoteService } from './services.js';

export const IMainProcessService = createDecorator<IMainProcessService>('mainProcessService');

export interface IMainProcessService extends IRemoteService {

	/**
	 * Returns a channel of the main process connection that structured-clones its
	 * messages (see `IStructuredCloneMessagePassingProtocol`). Its calls, results and
	 * events carry structured-cloneable data only: callers convert for example a `URI`
	 * to a string or a `VSBuffer` to a `Uint8Array`, and the receiving side converts
	 * them back. `ProxyChannel`s on it run with `enableMarshalling: false`, so nothing walks messages.
	 *
	 * Only windows have this connection.
	 */
	getStructuredCloneChannel(channelName: string): IChannel;

	/**
	 * Like {@link registerChannel}, but on the structured-clone connection, see
	 * {@link getStructuredCloneChannel}.
	 */
	registerStructuredCloneChannel(channelName: string, channel: IServerChannel<string>): void;
}

/**
 * Returns an `IRemoteService` over the structured-clone channels of `mainProcessService`,
 * for code that is shared with processes that only have the buffer based connection.
 */
export function toStructuredCloneRemoteService(mainProcessService: IMainProcessService): IRemoteService {
	return {
		_serviceBrand: undefined,
		getChannel: channelName => mainProcessService.getStructuredCloneChannel(channelName),
		registerChannel: (channelName, channel) => mainProcessService.registerStructuredCloneChannel(channelName, channel)
	};
}

/**
 * An implementation of `IMainProcessService` that leverages `IPCServer`.
 */
export class MainProcessService implements IMainProcessService {

	declare readonly _serviceBrand: undefined;

	constructor(
		private server: IPCServer,
		private router: StaticRouter
	) { }

	getChannel(channelName: string): IChannel {
		return this.server.getChannel(channelName, this.router);
	}

	registerChannel(channelName: string, channel: IServerChannel<string>): void {
		this.server.registerChannel(channelName, channel);
	}

	getStructuredCloneChannel(channelName: string): IChannel {
		throw new Error(`Structured-clone channels are only available in windows: ${channelName}`);
	}

	registerStructuredCloneChannel(channelName: string, channel: IServerChannel<string>): void {
		throw new Error(`Structured-clone channels are only available in windows: ${channelName}`);
	}
}
