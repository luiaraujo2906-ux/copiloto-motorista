/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import App from '../App';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
  },
}));

test('renders correctly', async () => {
  let app: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    app = ReactTestRenderer.create(<App />);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });

  expect(app).toBeDefined();
  if (!app) {
    return;
  }
  expect(
    app.root.findAllByProps({ children: 'Início' }).length,
  ).toBeGreaterThan(0);
  expect(app.root.findByProps({ children: 'Resumo de hoje' })).toBeDefined();
  expect(
    app.root.findByProps({ children: 'Tarifa configurada' }),
  ).toBeDefined();
  expect(AsyncStorage.getItem).toHaveBeenCalledWith(
    '@copiloto/assistant-settings-v1',
  );
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(
    '@copiloto/assistant-settings-v1',
    JSON.stringify({
      fuelEfficiencyInput: '',
      fuelPriceInput: '',
      oilChangeIntervalInput: '',
      oilPriceInput: '',
      fareSignalEnabled: true,
      automaticPaymentCollectionEnabled: true,
    }),
  );

  await ReactTestRenderer.act(() => {
    app?.root
      .findByProps({ accessibilityLabel: 'Ocultar valores' })
      .props.onPress();
  });
  expect(
    app.root.findAllByProps({ children: '••••••' }).length,
  ).toBeGreaterThan(0);

  await ReactTestRenderer.act(() => {
    app?.unmount();
  });
});
