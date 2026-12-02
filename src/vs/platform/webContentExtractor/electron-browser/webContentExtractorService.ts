/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerMainProcessRemoteService, registerSharedProcessRemoteService } from '../../ipc/electron-browser/services.js';
import { ISharedWebContentExtractorService, IWebContentExtractorService } from '../common/webContentExtractor.js';
import { WebContentExtractorChannelClient } from '../common/webContentExtractorIpc.js';

registerMainProcessRemoteService(IWebContentExtractorService, 'webContentExtractor', { channelClientCtor: WebContentExtractorChannelClient, structuredClone: true });
registerSharedProcessRemoteService(ISharedWebContentExtractorService, 'sharedWebContentExtractor');
