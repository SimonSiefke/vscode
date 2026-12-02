/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IAgentHostEnablementService } from '../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeMcpDiscoveryData, INativeMcpDiscoveryHelperService, NativeMcpDiscoveryHelperChannelName } from '../../../../platform/mcp/common/nativeMcpDiscoveryHelper.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { McpCopilotGlobalConfigurationService } from '../common/mcpCopilotGlobalConfigurationService.js';

export class NativeMcpCopilotGlobalConfigurationService extends McpCopilotGlobalConfigurationService {
	constructor(
		@IMainProcessService private readonly _mainProcessService: IMainProcessService,
		@IAgentHostEnablementService agentHostEnablementService: IAgentHostEnablementService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
		@ILogService logService: ILogService,
	) {
		super(agentHostEnablementService, remoteAgentService, logService);
	}

	protected override async loadLocalDiscoveryData(): Promise<INativeMcpDiscoveryData> {
		const data = await ProxyChannel.toService<INativeMcpDiscoveryHelperService>(this._mainProcessService.getStructuredCloneChannel(NativeMcpDiscoveryHelperChannelName), { disableMarshalling: true }).load();
		return {
			platform: data.platform,
			homedir: URI.revive(data.homedir),
			copilotHome: URI.revive(data.copilotHome),
			winAppData: URI.revive(data.winAppData),
			xdgHome: URI.revive(data.xdgHome),
		};
	}
}
