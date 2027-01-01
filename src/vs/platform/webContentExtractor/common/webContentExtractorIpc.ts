/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import { IChannel, ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IWebContentExtractorOptions, IWebContentExtractorService, WebContentExtractResult } from './webContentExtractor.js';

/**
 * Window side of the structured-clone `webContentExtractor` channel: sends the `URI`s as
 * strings and revives the `URI`s of redirect results.
 */
export class WebContentExtractorChannelClient implements IWebContentExtractorService {

	declare readonly _serviceBrand: undefined;

	constructor(private readonly channel: IChannel) { }

	async extract(uris: URI[], options?: IWebContentExtractorOptions): Promise<WebContentExtractResult[]> {
		const results = await this.channel.call<WebContentExtractResult[]>('extract', [uris.map(uri => uri.toString()), options]);
		return results.map(result => result.status === 'redirect' ? { ...result, toURI: URI.revive(result.toURI) } : result);
	}
}

/**
 * Returns the service to serve on the structured-clone `webContentExtractor` channel, which
 * parses the `URI` strings sent by {@link WebContentExtractorChannelClient}.
 */
export function toStructuredCloneWebContentExtractorService(service: IWebContentExtractorService): IWebContentExtractorService {
	return ProxyChannel.withOverrides(service, {
		extract: (uris: string[], options?: IWebContentExtractorOptions) => service.extract(uris.map(uri => URI.parse(uri)), options)
	});
}
