/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IExtensionLockService } from '../../../../platform/extensions/common/extensionLock.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { ExtensionHostKind } from '../../../services/extensions/common/extensionHostKind.js';
import { IExtensionService, IInternalExtensionService } from '../../../services/extensions/common/extensions.js';
import { IInternalExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { TimerService } from '../../../services/timer/browser/timerService.js';
import { MainThreadExtensionService } from '../../browser/mainThreadExtensionService.js';

suite('MainThreadExtensionService', () => {

	const disposables: Pick<DisposableStore, 'add'> = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the performance marks of its extension host on dispose', async () => {
		const never = new Promise<never>(() => { });
		const timerService = new TimerService(
			new class extends mock<ILifecycleService>() { override when() { return never; } },
			undefined!,
			new class extends mock<IExtensionService>() { override whenInstalledExtensionsRegistered() { return never; } },
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			NullTelemetryService,
			new class extends mock<IWorkbenchLayoutService>() { override readonly whenRestored = never; },
		);
		const createService = () => disposables.add(new MainThreadExtensionService(
			new class extends mock<IInternalExtHostContext>() {
				override readonly extensionHostKind = ExtensionHostKind.LocalProcess;
				override readonly internalExtensionService = new class extends mock<IInternalExtensionService>() { };
				override readonly isConnected = constObservable(true);
				override getProxy() { return undefined!; }
				override _setExtensionHostProxy() { }
				override _setAllMainProxyIdentifiers() { }
			},
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			undefined!,
			timerService,
			undefined!,
			undefined!,
			new class extends mock<IExtensionLockService>() { },
		));
		const first = createService();
		const second = createService();

		await first.$setPerformanceMarks([upcastPartial<PerformanceMark>({ name: 'code/first', startTime: 1 })]);
		await second.$setPerformanceMarks([upcastPartial<PerformanceMark>({ name: 'code/second', startTime: 2 })]);
		first.dispose();

		assert.deepStrictEqual(timerService.getPerformanceMarks(), [['localExtHost', [{ name: 'code/second', startTime: 2 }]]]);
	});
});
