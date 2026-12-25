/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { TasksQuickAccessProvider } from '../../browser/tasksQuickAccess.js';
import { TaskSorter } from '../../common/tasks.js';
import { ITaskService, IWorkspaceFolderTaskResult } from '../../common/taskService.js';

class TestTasksQuickAccessProvider extends TasksQuickAccessProvider {
	getPicks(disposables: DisposableStore) {
		return this._getPicks('', disposables, CancellationToken.None);
	}
}

suite('Tasks Quick Access', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createProvider(workspaceTasks: Promise<Map<string, IWorkspaceFolderTaskResult>>) {
		const taskService = new class extends mock<ITaskService>() {
			override createSorter() { return new TaskSorter([]); }
			override async getSavedTasks() { return []; }
			override getWorkspaceTasks() { return workspaceTasks; }
			override taskTypes() { return []; }
			override getTaskDescription() { return undefined; }
		};
		return store.add(new TestTasksQuickAccessProvider(
			new class extends mock<IExtensionService>() { },
			taskService,
			new TestConfigurationService(),
			new class extends mock<IQuickInputService>() { },
			new class extends mock<INotificationService>() { },
			new class extends mock<IDialogService>() { },
			new TestThemeService(),
			new class extends mock<IStorageService>() { },
		));
	}

	function createWorkspaceTasks(): Map<string, IWorkspaceFolderTaskResult> {
		const task = {
			_label: 'build',
			type: 'shell',
			configurationProperties: { icon: { id: 'beaker', color: 'terminal.ansiGreen' } },
			getDefinition: () => undefined,
			getKey: () => undefined,
			getWorkspaceFolder: () => undefined,
		};
		return new Map([['folder', { set: { tasks: [task] } } as unknown as IWorkspaceFolderTaskResult]]);
	}

	const countStyles = () => mainWindow.document.querySelectorAll('style').length;

	test('removes the styles of colored task icons when the picker is closed', async () => {
		const provider = createProvider(Promise.resolve(createWorkspaceTasks()));
		const before = countStyles();
		const disposables = store.add(new DisposableStore());
		await provider.getPicks(disposables);
		const open = countStyles();
		disposables.dispose();

		assert.deepStrictEqual({ open: open - before, closed: countStyles() - before }, { open: 1, closed: 0 });
	});

	test('adds no styles when the picker was closed while the tasks were loading', async () => {
		const workspaceTasks = new DeferredPromise<Map<string, IWorkspaceFolderTaskResult>>();
		const provider = createProvider(workspaceTasks.p);
		const before = countStyles();
		const disposables = store.add(new DisposableStore());
		const picks = provider.getPicks(disposables);
		disposables.dispose();
		await workspaceTasks.complete(createWorkspaceTasks());
		await picks;

		assert.strictEqual(countStyles() - before, 0);
	});
});
