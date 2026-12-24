/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Terminal } from '@xterm/xterm';
import { deepStrictEqual } from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { upcastDeepPartial, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AccesibleViewContentProvider, IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { ITerminalInstance, ITerminalService, IXtermTerminal } from '../../../../terminal/browser/terminal.js';
import { ITerminalContributionContext } from '../../../../terminal/browser/terminalExtensions.js';
import { TerminalAccessibleViewContribution } from '../../browser/terminal.accessibility.contribution.js';
import { TerminalAccessibilityHelpProvider } from '../../browser/terminalAccessibilityHelp.js';
import { TextAreaSyncAddon } from '../../browser/textAreaSyncAddon.js';

suite('TerminalAccessibleViewContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the help provider after computing the help content', () => {
		const shownProviders: AccesibleViewContentProvider[] = [];
		let disposeCount = 0;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(ITerminalService, { activeInstance: undefined, onDidChangeActiveInstance: Event.None });
		instantiationService.stub(IAccessibleViewService, { show: provider => { shownProviders.push(provider); } });
		instantiationService.stubInstance(TextAreaSyncAddon, { activate: () => { } });
		instantiationService.stubInstance(TerminalAccessibilityHelpProvider, { provideContent: () => 'help', dispose: () => { disposeCount++; } });
		const onDisposed = store.add(new Emitter<ITerminalInstance>());
		const instance = upcastPartial<ITerminalInstance>({ capabilities: store.add(new TerminalCapabilityStore()), onDidExecuteText: Event.None, onDisposed: onDisposed.event });
		const contribution = store.add(instantiationService.createInstance(TerminalAccessibleViewContribution, upcastPartial<ITerminalContributionContext>({ instance })));
		contribution.xtermReady(upcastDeepPartial<IXtermTerminal & { raw: Terminal }>({ raw: { loadAddon: () => { }, onWriteParsed: Event.None, onScroll: Event.None } }));
		contribution.show();

		const { customHelp } = shownProviders[0].options;
		const contents = [customHelp?.(), customHelp?.()];
		const disposedWhileTerminalIsAlive = disposeCount;
		onDisposed.fire(instance); // releases what the buffer provider keeps until the terminal is disposed

		deepStrictEqual({ contents, disposedWhileTerminalIsAlive }, { contents: ['help', 'help'], disposedWhileTerminalIsAlive: 2 });
	});
});
