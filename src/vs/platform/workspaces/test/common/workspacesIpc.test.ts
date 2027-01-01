/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { IChannel, IServerChannel, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IFolderBackupInfo, IWorkspaceBackupInfo } from '../../../backup/common/backup.js';
import { IWorkspaceIdentifier } from '../../../workspace/common/workspace.js';
import { IRecent, IRecentlyOpened, isRecentFolder, IWorkspaceFolderCreationData, IWorkspacesService } from '../../common/workspaces.js';
import { IWorkspacesMainService, toStructuredCloneWorkspacesClient, toStructuredCloneWorkspacesService } from '../../common/workspacesIpc.js';

/**
 * A channel that structured-clones what it sends, like Electron IPC does.
 */
function toStructuredCloneChannel(server: IServerChannel): IChannel {
	return {
		call: async <T>(command: string, arg?: unknown) => structuredClone(await server.call('', command, structuredClone(arg))) as T,
		listen: <T>(event: string, arg?: unknown) => Event.map(server.listen<T>('', event, structuredClone(arg)), e => structuredClone(e)),
	};
}

suite('Workspaces IPC (structured clone)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const workspace: IWorkspaceIdentifier = { id: 'workspace-id', configPath: URI.file('/folder/my.code-workspace') };
	const folderUri = URI.file('/folder/a b');
	const fileUri = URI.parse('vscode-remote://ssh-remote+host/file%20name.txt');

	function createClient() {
		const received: { method: string; args: unknown[] }[] = [];
		const record = (method: string, args: unknown[]) => received.push({ method, args });
		const recentlyOpened: IRecentlyOpened = { workspaces: [{ workspace, label: 'Label' }, { folderUri, remoteAuthority: undefined }], files: [{ fileUri, remoteAuthority: 'ssh-remote+host' }] };
		const mainService: IWorkspacesMainService = {
			_serviceBrand: undefined,
			onDidChangeRecentlyOpened: Event.None,
			enterWorkspace: async (...args) => { record('enterWorkspace', args); return { workspace, backupPath: '/backup' }; },
			createUntitledWorkspace: async (...args) => { record('createUntitledWorkspace', args); return workspace; },
			deleteUntitledWorkspace: async (...args) => { record('deleteUntitledWorkspace', args); },
			getWorkspaceIdentifier: async (...args) => { record('getWorkspaceIdentifier', args); return workspace; },
			addRecentlyOpened: async (...args) => { record('addRecentlyOpened', args); },
			removeRecentlyOpened: async (...args) => { record('removeRecentlyOpened', args); },
			clearRecentlyOpened: async (...args) => { record('clearRecentlyOpened', args); },
			getRecentlyOpened: async () => recentlyOpened,
			getDirtyWorkspaces: async () => [{ workspace }, { folderUri, remoteAuthority: 'remote' }] satisfies Array<IWorkspaceBackupInfo | IFolderBackupInfo>,
		};
		const serverChannel = ProxyChannel.fromService(toStructuredCloneWorkspacesService(mainService, new NullLogService()), store.add(new DisposableStore()), { enableMarshalling: false });
		const proxy = ProxyChannel.toService<IWorkspacesService>(toStructuredCloneChannel(serverChannel), { context: 7, enableMarshalling: false });
		return { client: toStructuredCloneWorkspacesClient(proxy, new NullLogService()), received, recentlyOpened };
	}

	test('sends URI arguments as strings and parses them in the main process', async () => {
		const { client, received } = createClient();

		await client.enterWorkspace(workspace.configPath);
		await client.createUntitledWorkspace([{ uri: folderUri, name: 'A' }] satisfies IWorkspaceFolderCreationData[], 'remote');
		await client.deleteUntitledWorkspace(workspace);
		await client.getWorkspaceIdentifier(workspace.configPath);
		await client.removeRecentlyOpened([folderUri, fileUri]);

		// Every URI arrives as a URI, equal to the one sent
		const uriToString = (value: unknown): unknown => value instanceof URI ? value.toString() : Array.isArray(value) ? value.map(uriToString) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, uriToString(v)])) : value;
		assert.deepStrictEqual(received.map(({ method, args }) => [method, ...args.map(uriToString)]), [
			['enterWorkspace', 7, workspace.configPath.toString()],
			['createUntitledWorkspace', 7, [{ uri: folderUri.toString(), name: 'A' }], 'remote'],
			['deleteUntitledWorkspace', 7, { id: workspace.id, configPath: workspace.configPath.toString() }],
			['getWorkspaceIdentifier', 7, workspace.configPath.toString()],
			['removeRecentlyOpened', 7, [folderUri.toString(), fileUri.toString()]],
		]);
		assert.ok(received[0].args[1] instanceof URI);
		assert.ok((received[4].args[1] as URI[]).every(uri => uri instanceof URI));
	});

	test('revives the URIs of results', async () => {
		const { client } = createClient();

		const entered = await client.enterWorkspace(workspace.configPath);
		assert.ok(entered?.workspace.configPath instanceof URI);
		assert.strictEqual(entered.workspace.configPath.toString(), workspace.configPath.toString());
		assert.strictEqual(entered.backupPath, '/backup');

		assert.ok((await client.getWorkspaceIdentifier(workspace.configPath)).configPath instanceof URI);
		assert.ok((await client.createUntitledWorkspace()).configPath instanceof URI);

		const dirty = await client.getDirtyWorkspaces();
		assert.ok((dirty[0] as IWorkspaceBackupInfo).workspace.configPath instanceof URI);
		assert.ok((dirty[1] as IFolderBackupInfo).folderUri instanceof URI);
		assert.strictEqual((dirty[1] as IFolderBackupInfo).folderUri.toString(), folderUri.toString());
	});

	test('recently opened entries round trip', async () => {
		const { client, received, recentlyOpened } = createClient();

		const result = await client.getRecentlyOpened();
		assert.deepStrictEqual(result.workspaces.map(recent => isRecentFolder(recent) ? recent.folderUri.toString() : recent.workspace.configPath.toString()), [workspace.configPath.toString(), folderUri.toString()]);
		assert.deepStrictEqual(result.files.map(recent => [recent.fileUri.toString(), recent.remoteAuthority]), [[fileUri.toString(), 'ssh-remote+host']]);
		assert.strictEqual(result.workspaces[0].label, 'Label');

		const recents: IRecent[] = [...recentlyOpened.workspaces, ...recentlyOpened.files];
		await client.addRecentlyOpened(recents);
		const added = received.find(r => r.method === 'addRecentlyOpened')!.args[1] as IRecent[];
		assert.strictEqual(added.length, 3);
		assert.ok(added.every(recent => Object.values(recent).some(value => value instanceof URI || (value as IWorkspaceIdentifier | undefined)?.configPath instanceof URI)));
	});
});
