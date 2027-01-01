/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import { IChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IChecksumService = createDecorator<IChecksumService>('checksumService');

export interface IChecksumService {

	readonly _serviceBrand: undefined;

	/**
	 * Computes the checksum of the contents of the resource.
	 */
	checksum(resource: URI): Promise<string>;
}

/**
 * Window side of the structured-clone `checksum` channel: sends the resource as a string.
 */
export class ChecksumChannelClient implements IChecksumService {

	declare readonly _serviceBrand: undefined;

	constructor(private readonly channel: IChannel) { }

	checksum(resource: URI): Promise<string> {
		return this.channel.call('checksum', [resource.toString()]);
	}
}

/**
 * Returns the service to serve on the structured-clone `checksum` channel, which parses
 * the resource that {@link ChecksumChannelClient} sends as a string.
 */
export function toStructuredCloneChecksumService(service: IChecksumService): IChecksumService {
	return ProxyChannel.withOverrides(service, {
		checksum: (resource: string) => service.checksum(URI.parse(resource))
	});
}
