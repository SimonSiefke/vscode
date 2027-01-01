/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IPickerQuickAccessItem } from '../../../../../platform/quickinput/browser/pickerQuickAccess.js';
import { IQuickInputHideEvent, IQuickInputService, IQuickPick, IQuickPickItem, NO_KEY_MODS, QuickInputHideReason } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { TaskQuickPick } from '../../browser/taskQuickPick.js';
import { TasksQuickAccessProvider } from '../../browser/tasksQuickAccess.js';
import { ContributedTask, TaskScope, TaskSorter, TaskSourceKind } from '../../common/tasks.js';
import { ITaskService, IWorkspaceFolderTaskResult } from '../../common/taskService.js';

class TestTasksQuickAccessProvider extends TasksQuickAccessProvider {
	getPicks(disposables: DisposableStore) {
		return this._getPicks('', disposables, CancellationToken.None);
	}
}

/**
 * A quick pick that stays open until the test hides it.
 */
class TestQuickPick extends mock<IQuickPick<IQuickPickItem, { useSeparators: true }>>() {
	private readonly _onDidHide = new Emitter<IQuickInputHideEvent>();
	override readonly onDidHide = this._onDidHide.event;
	override readonly onDidAccept = Event.None;
	override readonly onDidChangeValue = Event.None;
	override readonly onDidTriggerItemButton = Event.None;

	override show(): void { }

	override hide(): void {
		this._onDidHide.fire({ reason: QuickInputHideReason.Gesture });
	}

	override dispose(): void {
		this._onDidHide.dispose();
	}
}

suite('Tasks Quick Access', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createTask() {
		return new ContributedTask('build', {
			kind: TaskSourceKind.Extension, label: 'npm', extension: 'npm', scope: TaskScope.Workspace, workspaceFolder: undefined
		}, 'build', 'npm', { type: 'npm', _key: 'build' }, {}, false, {}, { icon: { id: 'beaker', color: 'terminal.ansiGreen' } });
	}

	function createWorkspaceTasks() {
		return new Map([['folder', upcastPartial<IWorkspaceFolderTaskResult>({ set: { tasks: [createTask()] } })]]);
	}

	function createTaskService(workspaceTasks: Promise<Map<string, IWorkspaceFolderTaskResult>>) {
		return new class extends mock<ITaskService>() {
			override createSorter() { return new TaskSorter([]); }
			override async getSavedTasks() { return []; }
			override getWorkspaceTasks() { return workspaceTasks; }
			override async tasks() { return [createTask()]; }
			override taskTypes() { return ['npm']; }
			override getTaskDescription() { return undefined; }
		};
	}

	function createQuickInputService(quickPick = new TestQuickPick()) {
		return upcastPartial<IQuickInputService>({ createQuickPick: (() => quickPick) as IQuickInputService['createQuickPick'] });
	}

	function createProvider(workspaceTasks: Promise<Map<string, IWorkspaceFolderTaskResult>>, quickPick?: TestQuickPick) {
		return store.add(new TestTasksQuickAccessProvider(
			new class extends mock<IExtensionService>() { },
			createTaskService(workspaceTasks),
			new TestConfigurationService(),
			createQuickInputService(quickPick),
			new class extends mock<INotificationService>() { },
			new class extends mock<IDialogService>() { },
			new TestThemeService(),
			store.add(new InMemoryStorageService()),
		));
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

	test('removes the styles of the second level when it is closed', async () => {
		const quickPick = new TestQuickPick();
		const provider = createProvider(Promise.resolve(new Map()), quickPick);
		const disposables = store.add(new DisposableStore());
		const picks = await provider.getPicks(disposables);
		const npmTasks = picks.find(pick => pick.label === '$(folder) npm') as IPickerQuickAccessItem;
		disposables.dispose(); // Quick Open closes before it accepts an entry
		const before = countStyles();
		npmTasks.accept!(NO_KEY_MODS, { inBackground: false });
		await timeout(0);
		const open = countStyles();
		quickPick.hide();
		await timeout(0);

		assert.deepStrictEqual({ open: open - before, closed: countStyles() - before }, { open: 1, closed: 0 });
	});

	test('showing the task picker ends when the first level is closed', async () => {
		const quickPick = new TestQuickPick();
		const taskQuickPick = store.add(new TaskQuickPick(
			createTaskService(Promise.resolve(createWorkspaceTasks())),
			new TestConfigurationService(),
			createQuickInputService(quickPick),
			new class extends mock<INotificationService>() { },
			new TestThemeService(),
			new class extends mock<IDialogService>() { },
			store.add(new InMemoryStorageService()),
		));
		let ended = false;
		taskQuickPick.show('').finally(() => { ended = true; });
		await timeout(0);
		const open = ended;
		quickPick.hide();
		await timeout(0);

		assert.deepStrictEqual({ open, closed: ended }, { open: false, closed: true });
	});
});
