/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AddFirstParameterToFunctions } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IFolderBackupInfo, isFolderBackupInfo, IWorkspaceBackupInfo } from '../../backup/common/backup.js';
import { ILogService } from '../../log/common/log.js';
import { IWorkspaceIdentifier, reviveIdentifier } from '../../workspace/common/workspace.js';
import { IEnterWorkspaceResult, IRecent, IRecentlyOpened, isRecentFile, IWorkspaceFolderCreationData, IWorkspacesService, RecentlyOpenedStorageData, restoreRecentlyOpened, toStoreData } from './workspaces.js';

/**
 * Data of the structured-clone `workspaces` channel: `URI` arguments are sent as strings,
 * recently opened entries in their storage form (see `toStoreData`).
 */
export interface IStructuredCloneWorkspaceIdentifier {
	readonly id: string;
	readonly configPath: string;
}

export interface IStructuredCloneWorkspaceFolderCreationData {
	readonly uri: string;
	readonly name?: string;
}

export function toStructuredCloneRecents(recents: IRecent[]): RecentlyOpenedStorageData {
	const recentlyOpened: IRecentlyOpened = { workspaces: [], files: [] };
	for (const recent of recents) {
		if (isRecentFile(recent)) {
			recentlyOpened.files.push(recent);
		} else {
			recentlyOpened.workspaces.push(recent);
		}
	}
	return toStoreData(recentlyOpened);
}

export function fromStructuredCloneRecents(data: RecentlyOpenedStorageData, logService: ILogService): IRecent[] {
	const recentlyOpened = restoreRecentlyOpened(data, logService);
	return [...recentlyOpened.workspaces, ...recentlyOpened.files];
}

/**
 * Returns the window side of the structured-clone `workspaces` channel. It converts `URI`
 * arguments to strings and revives the `URI`s in results.
 */
export function toStructuredCloneWorkspacesClient(service: IWorkspacesService, logService: ILogService): IWorkspacesService {
	const raw = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;

	return ProxyChannel.withOverrides<IWorkspacesService>(service, {
		enterWorkspace: async (workspaceUri: URI) => {
			const result = await raw.enterWorkspace(workspaceUri.toString()) as IEnterWorkspaceResult | undefined;
			return result && { ...result, workspace: reviveIdentifier(result.workspace) };
		},
		createUntitledWorkspace: async (folders?: IWorkspaceFolderCreationData[], remoteAuthority?: string) => {
			const structuredCloneFolders: IStructuredCloneWorkspaceFolderCreationData[] | undefined = folders?.map(folder => ({ uri: folder.uri.toString(), name: folder.name }));
			return reviveIdentifier(await raw.createUntitledWorkspace(structuredCloneFolders, remoteAuthority) as IWorkspaceIdentifier);
		},
		deleteUntitledWorkspace: (workspace: IWorkspaceIdentifier) => raw.deleteUntitledWorkspace({ id: workspace.id, configPath: workspace.configPath.toString() } satisfies IStructuredCloneWorkspaceIdentifier),
		getWorkspaceIdentifier: async (workspaceUri: URI) => reviveIdentifier(await raw.getWorkspaceIdentifier(workspaceUri.toString()) as IWorkspaceIdentifier),
		addRecentlyOpened: (recents: IRecent[]) => raw.addRecentlyOpened(toStructuredCloneRecents(recents)),
		removeRecentlyOpened: (workspaces: URI[]) => raw.removeRecentlyOpened(workspaces.map(workspace => workspace.toString())),
		getRecentlyOpened: async () => restoreRecentlyOpened(await raw.getRecentlyOpened() as RecentlyOpenedStorageData, logService),
		getDirtyWorkspaces: async () => {
			const dirtyWorkspaces = await raw.getDirtyWorkspaces() as Array<IWorkspaceBackupInfo | IFolderBackupInfo>;
			return dirtyWorkspaces.map(dirty => isFolderBackupInfo(dirty) ? { ...dirty, folderUri: URI.revive(dirty.folderUri) } : { ...dirty, workspace: reviveIdentifier(dirty.workspace) });
		},
	});
}

/**
 * `IWorkspacesService` as implemented in the main process, with the window id first.
 */
export type IWorkspacesMainService = AddFirstParameterToFunctions<IWorkspacesService, Promise<unknown> /* only methods, not events */, number /* window ID */>;

/**
 * Returns the service to serve on the structured-clone `workspaces` channel. It parses the
 * `URI` arguments that windows send as strings, and sends recently opened entries in their
 * storage form. See {@link toStructuredCloneWorkspacesClient} for the window side.
 */
export function toStructuredCloneWorkspacesService(service: IWorkspacesMainService, logService: ILogService): IWorkspacesMainService {
	return ProxyChannel.withOverrides(service, {
		enterWorkspace: (windowId: number, workspaceUri: string) => service.enterWorkspace(windowId, URI.parse(workspaceUri)),
		createUntitledWorkspace: (windowId: number, folders?: IStructuredCloneWorkspaceFolderCreationData[], remoteAuthority?: string) => service.createUntitledWorkspace(windowId, folders?.map(folder => ({ uri: URI.parse(folder.uri), name: folder.name })), remoteAuthority),
		deleteUntitledWorkspace: (windowId: number, workspace: IStructuredCloneWorkspaceIdentifier) => service.deleteUntitledWorkspace(windowId, { id: workspace.id, configPath: URI.parse(workspace.configPath) }),
		getWorkspaceIdentifier: (windowId: number, workspaceUri: string) => service.getWorkspaceIdentifier(windowId, URI.parse(workspaceUri)),
		addRecentlyOpened: (windowId: number, recents: RecentlyOpenedStorageData) => service.addRecentlyOpened(windowId, fromStructuredCloneRecents(recents, logService)),
		removeRecentlyOpened: (windowId: number, workspaces: string[]) => service.removeRecentlyOpened(windowId, workspaces.map(workspace => URI.parse(workspace))),
		getRecentlyOpened: async (windowId: number) => toStoreData(await service.getRecentlyOpened(windowId)),
	});
}
