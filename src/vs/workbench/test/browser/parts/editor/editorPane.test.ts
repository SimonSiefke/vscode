/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { EditorPane, EditorMemento } from '../../../../browser/parts/editor/editorPane.js';
import { EditorPlaceholder, WorkspaceTrustRequiredPlaceholderEditor } from '../../../../browser/parts/editor/editorPlaceholder.js';
import { IEditorSerializer, IEditorFactoryRegistry, EditorExtensions, EditorInputCapabilities, IEditorDescriptor, IEditorPane, IEditorMemento } from '../../../../common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { workbenchInstantiationService, TestEditorGroupView, TestEditorGroupsService, registerTestResourceEditor, TestEditorInput, createEditorPart, createEditorParts, TestEditorParts, TestTextResourceConfigurationService } from '../../workbenchTestServices.js';
import { isSerializedEditorGroupModel } from '../../../../common/editor/editorGroupModel.js';
import { Memento } from '../../../../common/memento.js';
import { TextResourceEditorInput } from '../../../../common/editor/textResourceEditorInput.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { URI } from '../../../../../base/common/uri.js';
import { EditorPaneDescriptor, EditorPaneRegistry } from '../../../../browser/editor.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { TestStorageService, TestWorkspaceTrustManagementService } from '../../../common/workbenchTestServices.js';
import { extUri } from '../../../../../base/common/resources.js';
import { EditorService } from '../../../../services/editor/browser/editorService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { GroupDirection, IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { MockScopableContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { IAuxiliaryWindowService } from '../../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { Event } from '../../../../../base/common/event.js';
import { AuxiliaryEditorPartImpl } from '../../../../browser/parts/editor/auxiliaryEditorPart.js';

const NullThemeService = new TestThemeService();

const editorRegistry: EditorPaneRegistry = Registry.as(EditorExtensions.EditorPane);
const editorInputRegistry: IEditorFactoryRegistry = Registry.as(EditorExtensions.EditorFactory);

class TestEditor extends EditorPane<Record<string, unknown>> {

	constructor(group: IEditorGroup,) {
		const disposables = new DisposableStore();
		super('TestEditor', group, NullTelemetryService, NullThemeService, disposables.add(new TestStorageService()));

		this._register(disposables);
	}

	override getId(): string { return 'testEditor'; }
	getTestMemento<T>(editorGroupService: IEditorGroupsService, configurationService: TestTextResourceConfigurationService, key: string): IEditorMemento<T> {
		return this.getEditorMemento<T>(editorGroupService, configurationService, key);
	}
	saveTestState(): void {
		this.saveState();
	}
	readSavedTestState(key: string): unknown {
		return JSON.parse(JSON.stringify(this.getMemento(StorageScope.WORKSPACE, StorageTarget.MACHINE)[key]));
	}
	static clearTestMementos(): void {
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Remove this fixture's cache without exposing a test API.
		const registry = EditorPane['EDITOR_MEMENTOS'];
		for (const [key, memento] of registry) {
			if (memento.id === 'testEditor') {
				registry.delete(key);
			}
		}
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Reset only the fixture's serialized state.
		Memento['workspaceMementos'].delete('memento/TestEditor');
	}
	layout(): void { }
	protected createEditor(): any { }
}

class OtherTestEditor extends EditorPane {

	constructor(group: IEditorGroup,) {
		const disposables = new DisposableStore();
		super('testOtherEditor', group, NullTelemetryService, NullThemeService, disposables.add(new TestStorageService()));

		this._register(disposables);
	}

	override getId(): string { return 'testOtherEditor'; }

	layout(): void { }
	protected createEditor(): any { }
}

class TestInputSerializer implements IEditorSerializer {

	canSerialize(editorInput: EditorInput): boolean {
		return true;
	}

	serialize(input: EditorInput): string {
		return input.toString();
	}

	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput {
		return {} as EditorInput;
	}
}

class TestInput extends EditorInput {

	readonly resource = undefined;

	override prefersEditorPane<T extends IEditorDescriptor<IEditorPane>>(editors: T[]): T | undefined {
		return editors[1];
	}

	override get typeId(): string {
		return 'testInput';
	}

	override resolve(): any {
		return null;
	}
}

class OtherTestInput extends EditorInput {

	readonly resource = undefined;

	override get typeId(): string {
		return 'otherTestInput';
	}

	override resolve(): any {
		return null;
	}
}
class TestResourceEditorInput extends TextResourceEditorInput { }

suite('EditorPane', () => {

	const disposables = new DisposableStore();

	teardown(() => {
		disposables.clear();
		TestEditor.clearTestMementos();
	});

	test('EditorPane API', async () => {
		const group = new TestEditorGroupView(1);
		const editor = new TestEditor(group);
		assert.ok(editor.group);
		const input = disposables.add(new OtherTestInput());
		const options = {};

		assert(!editor.isVisible());
		assert(!editor.input);

		await editor.setInput(input, options, Object.create(null), CancellationToken.None);
		// eslint-disable-next-line local/code-no-any-casts
		assert.strictEqual(<any>input, editor.input);
		editor.setVisible(true);
		assert(editor.isVisible());
		editor.dispose();
		editor.clearInput();
		editor.setVisible(false);
		assert(!editor.isVisible());
		assert(!editor.input);
		assert(!editor.getControl());
	});

	test('EditorPaneDescriptor', () => {
		const editorDescriptor = EditorPaneDescriptor.create(TestEditor, 'id', 'name');
		assert.strictEqual(editorDescriptor.typeId, 'id');
		assert.strictEqual(editorDescriptor.name, 'name');
	});

	test('Editor Pane Registration', function () {
		const editorDescriptor1 = EditorPaneDescriptor.create(TestEditor, 'id1', 'name');
		const editorDescriptor2 = EditorPaneDescriptor.create(OtherTestEditor, 'id2', 'name');

		const oldEditorsCnt = editorRegistry.getEditorPanes().length;
		const oldInputCnt = editorRegistry.getEditors().length;

		disposables.add(editorRegistry.registerEditorPane(editorDescriptor1, [new SyncDescriptor(TestInput)]));
		disposables.add(editorRegistry.registerEditorPane(editorDescriptor2, [new SyncDescriptor(TestInput), new SyncDescriptor(OtherTestInput)]));

		assert.strictEqual(editorRegistry.getEditorPanes().length, oldEditorsCnt + 2);
		assert.strictEqual(editorRegistry.getEditors().length, oldInputCnt + 3);

		assert.strictEqual(editorRegistry.getEditorPane(disposables.add(new TestInput())), editorDescriptor2);
		assert.strictEqual(editorRegistry.getEditorPane(disposables.add(new OtherTestInput())), editorDescriptor2);

		assert.strictEqual(editorRegistry.getEditorPaneByType('id1'), editorDescriptor1);
		assert.strictEqual(editorRegistry.getEditorPaneByType('id2'), editorDescriptor2);
		assert(!editorRegistry.getEditorPaneByType('id3'));
	});

	test('Editor Pane Lookup favors specific class over superclass (match on specific class)', function () {
		const d1 = EditorPaneDescriptor.create(TestEditor, 'id1', 'name');

		disposables.add(registerTestResourceEditor());
		disposables.add(editorRegistry.registerEditorPane(d1, [new SyncDescriptor(TestResourceEditorInput)]));

		const inst = workbenchInstantiationService(undefined, disposables);

		const group = new TestEditorGroupView(1);

		const editor = disposables.add(editorRegistry.getEditorPane(disposables.add(inst.createInstance(TestResourceEditorInput, URI.file('/fake'), 'fake', '', undefined, undefined)))!.instantiate(inst, group));
		assert.strictEqual(editor.getId(), 'testEditor');

		const otherEditor = disposables.add(editorRegistry.getEditorPane(disposables.add(inst.createInstance(TextResourceEditorInput, URI.file('/fake'), 'fake', '', undefined, undefined)))!.instantiate(inst, group));
		assert.strictEqual(otherEditor.getId(), 'workbench.editors.textResourceEditor');
	});

	test('Editor Pane Lookup favors specific class over superclass (match on super class)', function () {
		const inst = workbenchInstantiationService(undefined, disposables);

		const group = new TestEditorGroupView(1);

		disposables.add(registerTestResourceEditor());
		const editor = disposables.add(editorRegistry.getEditorPane(disposables.add(inst.createInstance(TestResourceEditorInput, URI.file('/fake'), 'fake', '', undefined, undefined)))!.instantiate(inst, group));

		assert.strictEqual('workbench.editors.textResourceEditor', editor.getId());
	});

	test('Editor Input Serializer', function () {
		const testInput = disposables.add(new TestEditorInput(URI.file('/fake'), 'testTypeId'));
		workbenchInstantiationService(undefined, disposables).invokeFunction(accessor => editorInputRegistry.start(accessor));
		disposables.add(editorInputRegistry.registerEditorSerializer(testInput.typeId, TestInputSerializer));

		let factory = editorInputRegistry.getEditorSerializer('testTypeId');
		assert(factory);

		factory = editorInputRegistry.getEditorSerializer(testInput);
		assert(factory);

		// throws when registering serializer for same type
		assert.throws(() => editorInputRegistry.registerEditorSerializer(testInput.typeId, TestInputSerializer));
	});

	test('EditorMemento - permanent removal clears an empty group without a pane', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const part = await createEditorPart(instantiationService, disposables);
		const liveGroup = part.activeGroup;
		const emptyGroup = part.addGroup(liveGroup, GroupDirection.RIGHT);
		const editor = disposables.add(new TestEditor(liveGroup));
		const memento = editor.getTestMemento<{ line: number }>(part, new TestTextResourceConfigurationService(), 'emptyGroupRemoval');
		const resource = URI.file('/empty-group.txt');
		const lateResource = URI.file('/late-group.txt');

		memento.saveEditorState(liveGroup, resource, { line: 1 });
		memento.saveEditorState(emptyGroup, resource, { line: 2 });
		editor.saveTestState(); // Initial storage cleanup must not hide a missing removal hook.
		part.removeGroup(emptyGroup);
		memento.saveEditorState(emptyGroup, lateResource, { line: 3 });

		assert.deepStrictEqual({
			removed: memento.loadEditorState(emptyGroup, resource),
			late: memento.loadEditorState(emptyGroup, lateResource),
			live: memento.loadEditorState(liveGroup, resource)
		}, { removed: undefined, late: undefined, live: { line: 1 } });
	});

	test('EditorMemento - permanent removal preserves shared state after the creator pane closes', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const part = await createEditorPart(instantiationService, disposables);
		const liveGroup = part.activeGroup;
		const emptyGroup = part.addGroup(liveGroup, GroupDirection.RIGHT);
		const editor = disposables.add(new TestEditor(liveGroup));
		const configuration = new TestTextResourceConfigurationService(new TestConfigurationService({ workbench: { editor: { sharedViewState: true } } }));
		const memento = editor.getTestMemento<{ line: number }>(part, configuration, 'sharedEmptyGroupRemoval');
		const resource = URI.file('/shared-empty-group.txt');

		memento.saveEditorState(liveGroup, resource, { line: 1 });
		memento.saveEditorState(emptyGroup, resource, { line: 2 });
		editor.dispose();
		part.removeGroup(emptyGroup);
		memento.saveEditorState(emptyGroup, resource, { line: 3 });

		assert.deepStrictEqual({
			live: memento.loadEditorState(liveGroup, resource),
			shared: memento.loadEditorState(new TestEditorGroupView(10005), resource)
		}, { live: { line: 1 }, shared: { line: 2 } });
	});

	test('EditorMemento - working-set round trips preserve view state', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, disposables);
		const part = parts.testMainPart;
		const originalGroup = part.activeGroup;
		const otherGroup = part.addGroup(originalGroup, GroupDirection.RIGHT);
		const editor = disposables.add(new TestEditor(originalGroup));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'workingSetRoundTrip');
		const resource = URI.file('/working-set.txt');
		memento.saveEditorState(originalGroup, resource, { line: 42 });
		memento.saveEditorState(otherGroup, resource, { line: 84 });
		const originalState = parts.saveWorkingSet('original layout');

		assert.strictEqual(await parts.applyWorkingSet(originalState), true);
		const replacement = part.activeGroup;
		const otherReplacement = part.getGroup(otherGroup.id)!;
		memento.saveEditorState(originalGroup, resource, { line: 100 });
		memento.saveEditorState(otherGroup, resource, { line: 200 });
		EditorPane.clearEditorGroupState(originalGroup); // A late window-close notification must not clear the replacement.
		const sameIdState = memento.loadEditorState(replacement, resource);
		const otherState = memento.loadEditorState(otherReplacement, resource);
		part.addGroup(replacement, GroupDirection.RIGHT);
		part.removeGroup(replacement);
		const differentState = parts.saveWorkingSet('different layout');
		assert.strictEqual(await parts.applyWorkingSet(originalState), true);
		assert.deepStrictEqual(memento.loadEditorState(part.activeGroup, resource), { line: 42 });
		memento.saveEditorState(part.activeGroup, resource, { line: 43 });
		assert.strictEqual(await parts.applyWorkingSet(differentState), true);
		assert.strictEqual(await parts.applyWorkingSet(originalState), true);

		assert.deepStrictEqual({
			replaced: replacement !== originalGroup,
			sameId: sameIdState,
			other: otherState,
			roundTrip: memento.loadEditorState(part.activeGroup, resource)
		}, { replaced: true, sameId: { line: 42 }, other: { line: 84 }, roundTrip: { line: 43 } });
	});

	test('EditorMemento - saved working set restores a group removed outside the transition', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, disposables);
		const root = parts.activeGroup;
		const split = parts.addGroup(root, GroupDirection.RIGHT);
		const editor = disposables.add(new TestEditor(root));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'savedWorkingSetGroupRemoval');
		const resource = URI.file('/saved-working-set-group.txt');

		memento.saveEditorState(root, resource, { line: 1 });
		memento.saveEditorState(split, resource, { line: 42 });
		editor.saveTestState();
		const saved = parts.saveWorkingSet('saved split');
		const secondReference = parts.saveWorkingSet('same split');
		try {
			parts.removeGroup(split);
			assert.strictEqual(parts.getGroup(split.id), undefined);
			assert.strictEqual(await parts.applyWorkingSet(saved), true);
			const restored = parts.getGroup(split.id);
			assert.ok(restored && restored !== split);
			assert.deepStrictEqual(memento.loadEditorState(restored, resource), { line: 42 });

			parts.removeGroup(restored);
			parts.deleteWorkingSet(saved);
			assert.deepStrictEqual(memento.loadEditorState(restored, resource), { line: 42 });
			parts.deleteWorkingSet(secondReference);
			assert.strictEqual(memento.loadEditorState(restored, resource), undefined);
		} finally {
			parts.deleteWorkingSet(saved);
			parts.deleteWorkingSet(secondReference);
		}
	});

	test('EditorMemento - deleting a working set during application preserves the pending restoration', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, disposables);
		const root = parts.activeGroup;
		const split = parts.addGroup(root, GroupDirection.RIGHT);
		const editor = disposables.add(new TestEditor(root));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'pendingWorkingSetGroupRemoval');
		const resource = URI.file('/pending-working-set-group.txt');

		memento.saveEditorState(split, resource, { line: 42 });
		const saved = parts.saveWorkingSet('pending split');
		parts.removeGroup(split);
		const applying = parts.applyWorkingSet(saved);
		parts.deleteWorkingSet(saved);

		assert.strictEqual(await applying, true);
		const restored = parts.getGroup(split.id);
		assert.ok(restored && restored !== split);
		assert.deepStrictEqual(memento.loadEditorState(restored, resource), { line: 42 });
		parts.removeGroup(restored);
		assert.strictEqual(memento.loadEditorState(restored, resource), undefined);
	});

	test('EditorMemento - an inactive persisted working set reserves its group ID', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const initialPart = await createEditorPart(instantiationService, disposables);
		const main = initialPart.createState();
		const root = main.serializedGrid.root;
		assert.strictEqual(root.type, 'branch');
		const leaf = root.data[0];
		assert.strictEqual(leaf.type, 'leaf');
		assert.ok(isSerializedEditorGroupModel(leaf.data));
		const savedGroupId = initialPart.activeGroup.id + 100;
		const workingSet = { id: 'persisted-set', name: 'persisted layout' };
		const storage = disposables.add(new TestStorageService());
		storage.store('editor.workingSets', JSON.stringify([{
			...workingSet,
			main: {
				...main,
				activeGroup: savedGroupId,
				mostRecentActiveGroups: [savedGroupId],
				serializedGrid: { ...main.serializedGrid, root: { ...root, data: [{ ...leaf, data: { ...leaf.data, id: savedGroupId } }] } }
			},
			auxiliary: { auxiliary: [], mru: [] }
		}]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		instantiationService.stub(IStorageService, storage);
		const parts = await createEditorParts(instantiationService, disposables);
		const editor = disposables.add(new TestEditor(parts.activeGroup));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'persistedWorkingSetGroup');
		const resource = URI.file('/persisted-working-set-group.txt');
		memento.saveEditorState(new TestEditorGroupView(savedGroupId), resource, { line: 42 });

		const unrelated = parts.addGroup(parts.activeGroup, GroupDirection.RIGHT);
		assert.ok(unrelated.id > savedGroupId);
		assert.strictEqual(parts.getGroup(savedGroupId), undefined);
		editor.saveTestState();
		try {
			assert.strictEqual(await parts.applyWorkingSet(workingSet), true);
			assert.strictEqual(parts.activeGroup.id, savedGroupId);
			assert.deepStrictEqual(memento.loadEditorState(parts.activeGroup, resource), { line: 42 });
		} finally {
			parts.deleteWorkingSet(workingSet);
		}
		assert.ok(storage.getNumber('editor.workingSets.lastGroupId', StorageScope.WORKSPACE, -1) >= savedGroupId);
	});

	test('EditorMemento - startup without restoring tabs preserves the main group identity below the working-set watermark', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const storage = disposables.add(new TestStorageService());
		instantiationService.stub(IStorageService, storage);
		const first = await createEditorParts(instantiationService, disposables);
		const originalGroupId = first.activeGroup.id;
		first.testMainPart.testSaveState();
		first.dispose();
		storage.store('editor.workingSets.lastGroupId', originalGroupId + 100, StorageScope.WORKSPACE, StorageTarget.MACHINE);

		const restored = disposables.add(instantiationService.createInstance(TestEditorParts));
		restored.testMainPart.create(mainWindow.document.createElement('div'), { restorePreviousState: false });
		restored.testMainPart.layout(1080, 800, 0, 0);
		await restored.whenReady;
		try {
			assert.deepStrictEqual({
				groups: restored.groups.map(group => group.id),
				hasRestorableLayout: restored.mainPart.hasRestorableState
			}, { groups: [originalGroupId], hasRestorableLayout: false });
		} finally {
			restored.testMainPart.clearState();
		}
	});

	test('EditorMemento - applying a working set removes unsaved group state', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, disposables);
		const editor = disposables.add(new TestEditor(parts.activeGroup));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'unsavedWorkingSetGroupRemoval');
		const resource = URI.file('/unsaved-working-set-group.txt');

		memento.saveEditorState(parts.activeGroup, resource, { line: 1 });
		editor.saveTestState();
		const saved = parts.saveWorkingSet('root only');
		try {
			const retiredGroups: IEditorGroup[] = [];
			for (const line of [42, 43]) {
				const split = parts.addGroup(parts.activeGroup, GroupDirection.RIGHT);
				retiredGroups.push(split);
				memento.saveEditorState(split, resource, { line });
				assert.strictEqual(await parts.applyWorkingSet(saved), true);
				assert.strictEqual(parts.getGroup(split.id), undefined);
			}
			editor.saveTestState();
			assert.deepStrictEqual({
				stored: editor.readSavedTestState('unsavedWorkingSetGroupRemoval'),
				retired: retiredGroups.map(group => memento.loadEditorState(group, resource)),
				live: memento.loadEditorState(parts.activeGroup, resource),
			}, {
				stored: [[resource.toString(), { [parts.activeGroup.id]: { line: 1 } }]],
				retired: [undefined, undefined],
				live: { line: 1 }
			});
		} finally {
			parts.deleteWorkingSet(saved);
		}
	});

	test('EditorMemento - working sets clear permanently closed modal groups', async () => {
		const instantiationService = workbenchInstantiationService({ contextKeyService: service => service.createInstance(MockScopableContextKeyService) }, disposables);
		instantiationService.invokeFunction(accessor => editorInputRegistry.start(accessor));
		instantiationService.stub(IAuxiliaryWindowService, new class extends mock<IAuxiliaryWindowService>() { override getWindow() { return undefined; } }());
		const parts = await createEditorParts(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, parts);
		const container = parts.testMainPart.getContainer()!;
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });

		const editor = disposables.add(new TestEditor(parts.activeGroup));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'modalWorkingSetRemoval');
		const resource = URI.file('/modal-working-set.txt');
		memento.saveEditorState(parts.activeGroup, resource, { line: 1 });
		editor.saveTestState();
		const workingSet = parts.saveWorkingSet('modal cleanup');

		async function applyWithModal() {
			const modal = await parts.createModalEditorPart();
			const group = modal.activeGroup;
			memento.saveEditorState(group, resource, { line: 42 });
			const closed = Event.toPromise(modal.onWillDispose);
			const applied = await parts.applyWorkingSet(workingSet);
			await closed;
			memento.saveEditorState(group, resource, { line: 99 });
			return { applied, removed: memento.loadEditorState(group, resource), live: memento.loadEditorState(parts.activeGroup, resource) };
		}

		try {
			assert.deepStrictEqual([await applyWithModal(), await applyWithModal()], [
				{ applied: true, removed: undefined, live: { line: 1 } },
				{ applied: true, removed: undefined, live: { line: 1 } }
			]);
		} finally {
			parts.deleteWorkingSet(workingSet);
		}
	});

	test('EditorMemento - cancelled auxiliary close remains live and saves state', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const parts = await createEditorParts(instantiationService, disposables);
		const enteredConfirmation = new DeferredPromise<void>();
		const confirmation = new DeferredPromise<boolean>();
		let confirm = () => { enteredConfirmation.complete(); return confirmation.p; };
		const part = disposables.add(instantiationService.createInstance(AuxiliaryEditorPartImpl, mainWindow.vscodeWindowId, parts, undefined, 'Auxiliary', () => confirm(), async () => { part.handleWindowUnload(); registration.dispose(); part.dispose(); return true; }));
		const registration = disposables.add(parts.registerPart(part));
		part.create(mainWindow.document.createElement('div'));
		part.layout(400, 300, 0, 0);
		await part.whenReady;
		const group = part.activeGroup;
		const editor = disposables.add(new TestEditor(group));
		const memento = editor.getTestMemento<{ line: number }>(parts, new TestTextResourceConfigurationService(), 'cancelledAuxiliaryClose');
		const resource = URI.file('/cancelled-auxiliary.txt');
		memento.saveEditorState(group, resource, { line: 42 });
		editor.saveTestState();

		const closing = part.close();
		await enteredConfirmation.p;
		assert.strictEqual(part.close(), closing, 'concurrent callers join the pending close');
		assert.deepStrictEqual(memento.loadEditorState(group, resource), { line: 42 });
		confirmation.complete(false);
		const cancelled = await closing;
		memento.saveEditorState(group, resource, { line: 84 });
		assert.deepStrictEqual({ cancelled, disposed: group.disposed, saved: memento.loadEditorState(group, resource) }, {
			cancelled: false, disposed: false, saved: { line: 84 }
		});

		confirm = async () => true;
		const closed = await part.close();
		memento.saveEditorState(group, resource, { line: 99 });
		assert.deepStrictEqual({ closed, disposed: group.disposed, saved: memento.loadEditorState(group, resource) }, {
			closed: true, disposed: true, saved: undefined
		});
	});

	test('EditorMemento - basics', function () {
		const testGroup0 = new TestEditorGroupView(0);
		const testGroup1 = new TestEditorGroupView(1);
		const testGroup4 = new TestEditorGroupView(4);

		const configurationService = new TestTextResourceConfigurationService();

		const editorGroupService = new TestEditorGroupsService([
			testGroup0,
			testGroup1,
			new TestEditorGroupView(2)
		]);

		interface TestViewState {
			line: number;
		}

		const rawMemento = Object.create(null);
		let memento = disposables.add(new EditorMemento<TestViewState>('id', 'key', rawMemento, 3, editorGroupService, configurationService));

		let res = memento.loadEditorState(testGroup0, URI.file('/A'));
		assert.ok(!res);

		memento.saveEditorState(testGroup0, URI.file('/A'), { line: 3 });
		res = memento.loadEditorState(testGroup0, URI.file('/A'));
		assert.ok(res);
		assert.strictEqual(res.line, 3);

		memento.saveEditorState(testGroup1, URI.file('/A'), { line: 5 });
		res = memento.loadEditorState(testGroup1, URI.file('/A'));
		assert.ok(res);
		assert.strictEqual(res.line, 5);

		// Ensure capped at 3 elements
		memento.saveEditorState(testGroup0, URI.file('/B'), { line: 1 });
		memento.saveEditorState(testGroup0, URI.file('/C'), { line: 1 });
		memento.saveEditorState(testGroup0, URI.file('/D'), { line: 1 });
		memento.saveEditorState(testGroup0, URI.file('/E'), { line: 1 });

		assert.ok(!memento.loadEditorState(testGroup0, URI.file('/A')));
		assert.ok(!memento.loadEditorState(testGroup0, URI.file('/B')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/C')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/D')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/E')));

		// Save at an unknown group
		memento.saveEditorState(testGroup4, URI.file('/E'), { line: 1 });
		assert.ok(memento.loadEditorState(testGroup4, URI.file('/E'))); // only gets removed when memento is saved
		memento.saveEditorState(testGroup4, URI.file('/C'), { line: 1 });
		assert.ok(memento.loadEditorState(testGroup4, URI.file('/C'))); // only gets removed when memento is saved

		memento.saveState();

		memento = disposables.add(new EditorMemento('id', 'key', rawMemento, 3, editorGroupService, configurationService));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/C')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/D')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/E')));

		// Check on entries no longer there from invalid groups
		assert.ok(!memento.loadEditorState(testGroup4, URI.file('/E')));
		assert.ok(!memento.loadEditorState(testGroup4, URI.file('/C')));

		memento.clearEditorState(URI.file('/C'), testGroup4);
		memento.clearEditorState(URI.file('/E'));

		assert.ok(!memento.loadEditorState(testGroup4, URI.file('/C')));
		assert.ok(memento.loadEditorState(testGroup0, URI.file('/D')));
		assert.ok(!memento.loadEditorState(testGroup0, URI.file('/E')));
	});

	test('EditorMemento - move', function () {
		const testGroup0 = new TestEditorGroupView(0);

		const configurationService = new TestTextResourceConfigurationService();
		const editorGroupService = new TestEditorGroupsService([testGroup0]);

		interface TestViewState { line: number }

		const rawMemento = Object.create(null);
		const memento = disposables.add(new EditorMemento<TestViewState>('id', 'key', rawMemento, 3, editorGroupService, configurationService));

		memento.saveEditorState(testGroup0, URI.file('/some/folder/file-1.txt'), { line: 1 });
		memento.saveEditorState(testGroup0, URI.file('/some/folder/file-2.txt'), { line: 2 });
		memento.saveEditorState(testGroup0, URI.file('/some/other/file.txt'), { line: 3 });

		memento.moveEditorState(URI.file('/some/folder/file-1.txt'), URI.file('/some/folder/file-moved.txt'), extUri);

		let res = memento.loadEditorState(testGroup0, URI.file('/some/folder/file-1.txt'));
		assert.ok(!res);

		res = memento.loadEditorState(testGroup0, URI.file('/some/folder/file-moved.txt'));
		assert.strictEqual(res?.line, 1);

		memento.moveEditorState(URI.file('/some/folder'), URI.file('/some/folder-moved'), extUri);

		res = memento.loadEditorState(testGroup0, URI.file('/some/folder-moved/file-moved.txt'));
		assert.strictEqual(res?.line, 1);

		res = memento.loadEditorState(testGroup0, URI.file('/some/folder-moved/file-2.txt'));
		assert.strictEqual(res?.line, 2);
	});

	test('EditoMemento - use with editor input', function () {
		const testGroup0 = new TestEditorGroupView(0);

		interface TestViewState {
			line: number;
		}

		class TestEditorInput extends EditorInput {
			constructor(public resource: URI, private id = 'testEditorInputForMementoTest') {
				super();
			}
			override get typeId() { return 'testEditorInputForMementoTest'; }
			override async resolve(): Promise<IDisposable | null> { return null; }

			override matches(other: TestEditorInput): boolean {
				return other && this.id === other.id && other instanceof TestEditorInput;
			}
		}

		const rawMemento = Object.create(null);
		const memento = disposables.add(new EditorMemento<TestViewState>('id', 'key', rawMemento, 3, new TestEditorGroupsService(), new TestTextResourceConfigurationService()));

		const testInputA = disposables.add(new TestEditorInput(URI.file('/A')));

		let res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(!res);

		memento.saveEditorState(testGroup0, testInputA, { line: 3 });
		res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(res);
		assert.strictEqual(res.line, 3);

		// State removed when input gets disposed
		testInputA.dispose();
		res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(!res);
	});

	test('EditoMemento - clear on editor dispose', function () {
		const testGroup0 = new TestEditorGroupView(0);

		interface TestViewState {
			line: number;
		}

		class TestEditorInput extends EditorInput {
			constructor(public resource: URI, private id = 'testEditorInputForMementoTest') {
				super();
			}
			override get typeId() { return 'testEditorInputForMementoTest'; }
			override async resolve(): Promise<IDisposable | null> { return null; }

			override matches(other: TestEditorInput): boolean {
				return other && this.id === other.id && other instanceof TestEditorInput;
			}
		}

		const rawMemento = Object.create(null);
		const memento = disposables.add(new EditorMemento<TestViewState>('id', 'key', rawMemento, 3, new TestEditorGroupsService(), new TestTextResourceConfigurationService()));

		const testInputA = disposables.add(new TestEditorInput(URI.file('/A')));

		let res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(!res);

		memento.saveEditorState(testGroup0, testInputA.resource, { line: 3 });
		res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(res);
		assert.strictEqual(res.line, 3);

		// State not yet removed when input gets disposed
		// because we used resource
		testInputA.dispose();
		res = memento.loadEditorState(testGroup0, testInputA);
		assert.ok(res);

		const testInputB = disposables.add(new TestEditorInput(URI.file('/B')));

		res = memento.loadEditorState(testGroup0, testInputB);
		assert.ok(!res);

		memento.saveEditorState(testGroup0, testInputB.resource, { line: 3 });
		res = memento.loadEditorState(testGroup0, testInputB);
		assert.ok(res);
		assert.strictEqual(res.line, 3);

		memento.clearEditorStateOnDispose(testInputB.resource, testInputB);

		// State removed when input gets disposed
		testInputB.dispose();
		res = memento.loadEditorState(testGroup0, testInputB);
		assert.ok(!res);
	});

	test('EditorMemento - workbench.editor.sharedViewState', function () {
		const testGroup0 = new TestEditorGroupView(0);
		const testGroup1 = new TestEditorGroupView(1);

		const configurationService = new TestTextResourceConfigurationService(new TestConfigurationService({
			workbench: {
				editor: {
					sharedViewState: true
				}
			}
		}));
		const editorGroupService = new TestEditorGroupsService([testGroup0]);

		interface TestViewState { line: number }

		const rawMemento = Object.create(null);
		const memento = disposables.add(new EditorMemento<TestViewState>('id', 'key', rawMemento, 3, editorGroupService, configurationService));

		const resource = URI.file('/some/folder/file-1.txt');
		memento.saveEditorState(testGroup0, resource, { line: 1 });

		let res = memento.loadEditorState(testGroup0, resource);
		assert.strictEqual(res!.line, 1);

		res = memento.loadEditorState(testGroup1, resource);
		assert.strictEqual(res!.line, 1);

		memento.saveEditorState(testGroup0, resource, { line: 3 });

		res = memento.loadEditorState(testGroup1, resource);
		assert.strictEqual(res!.line, 3);

		memento.saveEditorState(testGroup1, resource, { line: 1 });

		res = memento.loadEditorState(testGroup1, resource);
		assert.strictEqual(res!.line, 1);

		memento.clearEditorState(resource, testGroup0);
		memento.clearEditorState(resource, testGroup1);

		res = memento.loadEditorState(testGroup1, resource);
		assert.strictEqual(res!.line, 1);

		memento.clearEditorState(resource);

		res = memento.loadEditorState(testGroup1, resource);
		assert.ok(!res);
	});

	test('a superseded placeholder neither renders nor starts looking up its primary action', async () => {
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<void>();
		const first = disposables.add(new OtherTestInput());
		const second = disposables.add(new OtherTestInput());
		const lookups: EditorInput[] = [];
		class TestPlaceholder extends EditorPlaceholder {
			protected override async getContents(input: EditorInput) {
				if (input === first) {
					started.complete();
					await pending.p;
				}
				return { icon: '', label: input === first ? 'First' : 'Second', actions: [] };
			}
			protected override providePrimaryActionContent(input: EditorInput) {
				lookups.push(input);
			}
		}
		const editor = disposables.add(new TestPlaceholder('test', new TestEditorGroupView(1), NullTelemetryService, NullThemeService, disposables.add(new TestStorageService())));
		const parent = document.createElement('div');
		editor.create(parent);
		const opening = editor.setInput(first, {}, {}, CancellationToken.None);
		await started.p;
		await editor.setInput(second, {}, {}, CancellationToken.None);
		await pending.complete();
		await opening;
		assert.deepStrictEqual([parent.textContent, lookups], ['Second', [second]]);
	});

	test('WorkspaceTrustRequiredEditor', async function () {

		class TrustRequiredTestEditor extends EditorPane {
			constructor(group: IEditorGroup, @ITelemetryService telemetryService: ITelemetryService) {
				super('TestEditor', group, NullTelemetryService, NullThemeService, disposables.add(new TestStorageService()));
			}

			override getId(): string { return 'trustRequiredTestEditor'; }
			layout(): void { }
			protected createEditor(): any { }
		}

		class TrustRequiredTestInput extends EditorInput {

			readonly resource = undefined;

			override get typeId(): string {
				return 'trustRequiredTestInput';
			}

			override get capabilities(): EditorInputCapabilities {
				return EditorInputCapabilities.RequiresTrust;
			}

			override resolve(): any {
				return null;
			}
		}

		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const workspaceTrustService = disposables.add(instantiationService.createInstance(TestWorkspaceTrustManagementService));
		instantiationService.stub(IWorkspaceTrustManagementService, workspaceTrustService);
		workspaceTrustService.setWorkspaceTrust(false);

		const editorPart = await createEditorPart(instantiationService, disposables);
		instantiationService.stub(IEditorGroupsService, editorPart);

		const editorService = disposables.add(instantiationService.createInstance(EditorService, undefined));
		instantiationService.stub(IEditorService, editorService);

		const group = editorPart.activeGroup;

		const editorDescriptor = EditorPaneDescriptor.create(TrustRequiredTestEditor, 'id1', 'name');
		disposables.add(editorRegistry.registerEditorPane(editorDescriptor, [new SyncDescriptor(TrustRequiredTestInput)]));

		const testInput = disposables.add(new TrustRequiredTestInput());

		await group.openEditor(testInput);
		assert.strictEqual(group.activeEditorPane?.getId(), WorkspaceTrustRequiredPlaceholderEditor.ID);

		const getEditorPaneIdAsync = () => new Promise(resolve => {
			disposables.add(editorService.onDidActiveEditorChange(() => {
				resolve(group.activeEditorPane?.getId());
			}));
		});

		workspaceTrustService.setWorkspaceTrust(true);

		assert.strictEqual(await getEditorPaneIdAsync(), 'trustRequiredTestEditor');

		workspaceTrustService.setWorkspaceTrust(false);
		assert.strictEqual(await getEditorPaneIdAsync(), WorkspaceTrustRequiredPlaceholderEditor.ID);

		await group.closeAllEditors();
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
