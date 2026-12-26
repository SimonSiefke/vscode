/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { localize2 } from '../../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../../browser/parts/views/viewPaneContainer.js';
import { Extensions, IViewContainersRegistry, IViewDescriptor, IViewsRegistry, ViewContainerLocation } from '../../../../common/views.js';
import { ExtensionAccessibilityHelpDialogContribution } from '../../browser/extensionAccesibilityHelp.contribution.js';

suite('ExtensionAccessibilityHelpDialogContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function countDisposables(disposable: IDisposable): number {
		const children: unknown = Reflect.get(disposable, '_toDispose');
		return children instanceof Set ? [...children].reduce((sum, child) => sum + countDisposables(child), 1) : 1;
	}

	test('keeps one registration per view when the keybindings are updated', () => {
		const containersRegistry = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry);
		const viewsRegistry = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);
		const container = containersRegistry.registerViewContainer({
			id: 'testAccessibilityHelpContainer',
			title: localize2('test', 'test'),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer)
		}, ViewContainerLocation.Sidebar);
		store.add(toDisposable(() => containersRegistry.deregisterViewContainer(container)));

		const onDidUpdateKeybindings = store.add(new Emitter<void>());
		const contribution = store.add(new ExtensionAccessibilityHelpDialogContribution(new class extends mock<IKeybindingService>() {
			override readonly onDidUpdateKeybindings = onDidUpdateKeybindings.event;
		}));
		const view: IViewDescriptor = {
			id: 'testAccessibilityHelpView',
			name: localize2('test', 'test'),
			ctorDescriptor: null!,
			accessibilityHelpContent: new MarkdownString('help')
		};
		const getRegistrationCount = () => AccessibleViewRegistry.getImplementations().filter(implementation => implementation.name === view.id).length;

		viewsRegistry.registerViews([view], container);
		const registrations: Map<string, IDisposable> = Reflect.get(contribution, '_viewHelpDialogMap');
		onDidUpdateKeybindings.fire();
		const before = countDisposables(registrations.get(view.id)!);
		onDidUpdateKeybindings.fire();
		onDidUpdateKeybindings.fire();
		const after = countDisposables(registrations.get(view.id)!);
		const registrationCount = getRegistrationCount();
		viewsRegistry.deregisterViews([view], container);

		assert.deepStrictEqual({
			addedDisposables: after - before,
			registrationCount,
			registrationCountAfterDeregister: getRegistrationCount(),
			hasView: registrations.has(view.id)
		}, {
			addedDisposables: 0,
			registrationCount: 1,
			registrationCountAfterDeregister: 0,
			hasView: false
		});
	});
});
