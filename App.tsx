import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Animated,
  AppState,
  AppStateStatus,
  Image,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  StatusBar,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import {
  PaymentRecord,
  screenMonitor,
  ScreenMonitorStatus,
} from './src/native/screenMonitor';
import {
  connectMonitorStream,
  MonitorStreamState,
} from './src/native/monitorStream';
import {
  NormalizedScreen,
  ScreenObservation,
  normalizeScreen,
} from './src/screen/screenModel';
import { identifyScreen, ScreenDetection } from './src/screen/screenRegistry';
import {
  calculateVehicleCosts,
  calculateFareSignal,
  DEFAULT_DRIVER_RATE_PER_KM,
  VehicleCostSettings,
} from './src/screen/fareSignal';
import {
  odometer,
  OdometerStatus,
  movementMonitor,
  MovementStatus,
} from './src/native/movementMonitor';

type IdentifiedScreen = NormalizedScreen & {
  screenDetection: ScreenDetection | null;
};

type AssistantSettings = {
  fuelEfficiencyInput: string;
  fuelPriceInput: string;
  oilChangeIntervalInput: string;
  oilPriceInput: string;
  fareSignalEnabled: boolean;
  automaticPaymentCollectionEnabled: boolean;
};

const ASSISTANT_SETTINGS_STORAGE_KEY = '@copiloto/assistant-settings-v1';
const defaultAssistantSettings: AssistantSettings = {
  fuelEfficiencyInput: '',
  fuelPriceInput: '',
  oilChangeIntervalInput: '',
  oilPriceInput: '',
  fareSignalEnabled: true,
  automaticPaymentCollectionEnabled: true,
};

function isAssistantSettings(value: unknown): value is AssistantSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const settings = value as Record<string, unknown>;
  return (
    typeof settings.fuelEfficiencyInput === 'string' &&
    typeof settings.fuelPriceInput === 'string' &&
    typeof settings.oilChangeIntervalInput === 'string' &&
    typeof settings.oilPriceInput === 'string' &&
    typeof settings.fareSignalEnabled === 'boolean' &&
    typeof settings.automaticPaymentCollectionEnabled === 'boolean'
  );
}

type AppTab = 'home' | 'history' | 'odometer' | 'settings';

const appTabs: AppTab[] = ['home', 'history', 'odometer', 'settings'];
const appTabLabels: Record<AppTab, string> = {
  home: 'Início',
  history: 'Histórico',
  odometer: 'Odômetro',
  settings: 'Configurações',
};

const defaultPaymentPresets = [6, 10, 15];

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Ocorreu um erro inesperado.';
}

function parseAmount(value: string) {
  const trimmedValue = value.trim();
  const normalizedValue = trimmedValue.includes(',')
    ? trimmedValue.replace(/\./g, '').replace(',', '.')
    : trimmedValue;
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalizedValue)) {
    return null;
  }
  const amount = Number(normalizedValue);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function parseVehicleDistance(value: string) {
  const trimmedValue = value.trim();
  const normalizedValue = /^\d{1,3}(?:\.\d{3})+$/.test(trimmedValue)
    ? trimmedValue.replace(/\./g, '')
    : trimmedValue;
  return parseAmount(normalizedValue);
}

function parsePaymentAmount(value: string) {
  return parseAmount(value.trim().replace(/^R\$\s*/i, ''));
}

function getLocalDateValue(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatDateValue(value: string) {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

function mergePaymentRecords(
  first: PaymentRecord[],
  second: PaymentRecord[],
): PaymentRecord[] {
  const records = new Map<number, PaymentRecord>();
  [...first, ...second].forEach(record =>
    records.set(record.timestamp, record),
  );
  return [...records.values()].sort(
    (left, right) => right.timestamp - left.timestamp,
  );
}

function App() {
  const [status, setStatus] = useState<ScreenMonitorStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const latestScreenRef = useRef<IdentifiedScreen | null>(null);
  const previousScreenIdRef = useRef<string | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const pagesRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const [paymentPresets, setPaymentPresets] = useState(defaultPaymentPresets);
  const [paymentPresetInput, setPaymentPresetInput] = useState('');
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [paymentPromptVisible, setPaymentPromptVisible] = useState(false);
  const [paymentSuggestedFare, setPaymentSuggestedFare] = useState('');
  const [paymentAmountInput, setPaymentAmountInput] = useState('');
  const [paymentCurrentAmount, setPaymentCurrentAmount] = useState<
    number | null
  >(null);
  const [paymentEntryVisible, setPaymentEntryVisible] = useState(false);
  const [paymentQr, setPaymentQr] = useState<string | null>(null);
  const [paymentQrError, setPaymentQrError] = useState<string | null>(null);
  const [paymentAmountError, setPaymentAmountError] = useState<string | null>(
    null,
  );
  const [paymentQrLoading, setPaymentQrLoading] = useState(false);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentDataError, setPaymentDataError] = useState<string | null>(null);
  const [paymentStartDate, setPaymentStartDate] = useState(() =>
    getLocalDateValue(new Date()),
  );
  const [paymentEndDate, setPaymentEndDate] = useState(() =>
    getLocalDateValue(new Date()),
  );
  const [datePickerField, setDatePickerField] = useState<
    'start' | 'end' | null
  >(null);
  const [calendarMonth, setCalendarMonth] = useState(() => new Date());
  const [pixKeyInput, setPixKeyInput] = useState('');
  const [pixNameInput, setPixNameInput] = useState('');
  const [pixCityInput, setPixCityInput] = useState('SAO PAULO');
  const [pixConfigBusy, setPixConfigBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [movementBusy, setMovementBusy] = useState(false);
  const [movementEnabled, setMovementEnabled] = useState(false);
  const [movementStatus, setMovementStatus] = useState<MovementStatus>({
    state: 'unknown',
    source: 'none',
  });
  const [odometerStatus, setOdometerStatus] = useState<OdometerStatus>({
    distanceMeters: 0,
    running: false,
    hasFix: false,
  });
  const [odometerBusy, setOdometerBusy] = useState(false);
  const [odometerError, setOdometerError] = useState<string | null>(null);
  const [driverRateInput, setDriverRateInput] = useState(
    DEFAULT_DRIVER_RATE_PER_KM.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
  );
  const [driverRateBusy, setDriverRateBusy] = useState(false);
  const [driverRateReady, setDriverRateReady] = useState(false);
  const [driverRateError, setDriverRateError] = useState<string | null>(null);
  const [driverRatePerKm, setDriverRatePerKm] = useState(
    DEFAULT_DRIVER_RATE_PER_KM,
  );
  const driverRatePerKmRef = useRef(DEFAULT_DRIVER_RATE_PER_KM);
  const [fuelEfficiencyInput, setFuelEfficiencyInput] = useState(
    defaultAssistantSettings.fuelEfficiencyInput,
  );
  const [fuelPriceInput, setFuelPriceInput] = useState(
    defaultAssistantSettings.fuelPriceInput,
  );
  const [oilChangeIntervalInput, setOilChangeIntervalInput] = useState(
    defaultAssistantSettings.oilChangeIntervalInput,
  );
  const [oilPriceInput, setOilPriceInput] = useState(
    defaultAssistantSettings.oilPriceInput,
  );
  const [fareSignalEnabled, setFareSignalEnabled] = useState(
    defaultAssistantSettings.fareSignalEnabled,
  );
  const fareSignalEnabledRef = useRef(
    defaultAssistantSettings.fareSignalEnabled,
  );
  const [
    automaticPaymentCollectionEnabled,
    setAutomaticPaymentCollectionEnabled,
  ] = useState(defaultAssistantSettings.automaticPaymentCollectionEnabled);
  const automaticPaymentCollectionEnabledRef = useRef(
    defaultAssistantSettings.automaticPaymentCollectionEnabled,
  );
  const [assistantSettingsReady, setAssistantSettingsReady] = useState(false);
  const assistantSettingsReadyRef = useRef(false);
  const [assistantSettingsWritable, setAssistantSettingsWritable] =
    useState(false);
  const [assistantSettingsError, setAssistantSettingsError] = useState<
    string | null
  >(null);
  const assistantSettingsSaveQueueRef = useRef<Promise<void>>(
    Promise.resolve(),
  );
  const vehicleCostSettings = useMemo<VehicleCostSettings | null>(() => {
    const fuelEfficiencyKmPerLiter = parseAmount(fuelEfficiencyInput);
    const fuelPricePerLiter = parseAmount(fuelPriceInput);
    const oilChangeIntervalKm = parseVehicleDistance(oilChangeIntervalInput);
    const oilPrice = parseAmount(oilPriceInput);
    if (
      fuelEfficiencyKmPerLiter === null ||
      fuelPricePerLiter === null ||
      oilChangeIntervalKm === null ||
      oilPrice === null
    ) {
      return null;
    }
    return {
      fuelEfficiencyKmPerLiter,
      fuelPricePerLiter,
      oilChangeIntervalKm,
      oilPrice,
    };
  }, [
    fuelEfficiencyInput,
    fuelPriceInput,
    oilChangeIntervalInput,
    oilPriceInput,
  ]);
  const vehicleCostSettingsRef = useRef(vehicleCostSettings);
  vehicleCostSettingsRef.current = vehicleCostSettings;
  const assistantSettings = useMemo<AssistantSettings>(
    () => ({
      fuelEfficiencyInput,
      fuelPriceInput,
      oilChangeIntervalInput,
      oilPriceInput,
      fareSignalEnabled,
      automaticPaymentCollectionEnabled,
    }),
    [
      automaticPaymentCollectionEnabled,
      fareSignalEnabled,
      fuelEfficiencyInput,
      fuelPriceInput,
      oilChangeIntervalInput,
      oilPriceInput,
    ],
  );
  const [dailyGoal, setDailyGoal] = useState<number | null>(null);
  const [dailyGoalInput, setDailyGoalInput] = useState('');
  const [dailyGoalBusy, setDailyGoalBusy] = useState(false);
  const [dailyGoalError, setDailyGoalError] = useState<string | null>(null);
  const [valuesVisible, setValuesVisible] = useState(true);
  const [odometerElapsedMs, setOdometerElapsedMs] = useState(0);
  const [odometerStartedAt, setOdometerStartedAt] = useState<number | null>(
    null,
  );
  const [clockNow, setClockNow] = useState(Date.now());
  const paymentPromptOpenRef = useRef(false);
  const paymentQrRequestRef = useRef(0);
  const paymentAmountInputRef =
    useRef<React.ElementRef<typeof TextInput>>(null);
  const paymentStatusOpacity = useRef(new Animated.Value(1)).current;
  const windowSize = useWindowDimensions();
  const [streamState, setStreamState] = useState<{
    state: MonitorStreamState;
    message?: string;
  }>({ state: 'disabled' });

  const refreshStatus = useCallback(async () => {
    try {
      const nextStatus = await screenMonitor.getStatus();
      setStatus(nextStatus);
      setStatusError(null);
    } catch (error) {
      setStatusError(getErrorMessage(error));
    }
  }, []);

  const refreshPaymentData = useCallback(async () => {
    if (!screenMonitor.isAvailable) {
      return;
    }
    try {
      const data = await screenMonitor.getPaymentData();
      setPaymentPresets(data.presets);
      setPayments(current => mergePaymentRecords(data.payments, current));
      setPixKeyInput(data.pixKey);
      setPixNameInput(data.pixName);
      setPixCityInput(data.pixCity);
      setPaymentDataError(null);
    } catch (error) {
      setPaymentDataError(getErrorMessage(error));
    }
  }, []);

  const syncFareSignal = useCallback(
    (signal: ReturnType<typeof calculateFareSignal>) => {
      if (!screenMonitor.isAvailable) {
        return;
      }

      const request =
        assistantSettingsReadyRef.current &&
        fareSignalEnabledRef.current &&
        signal
          ? screenMonitor.showFareSignal(signal)
          : screenMonitor.hideFareSignal();
      request.catch(error => setStatusError(getErrorMessage(error)));
    },
    [],
  );

  useEffect(() => {
    let active = true;
    const loadAssistantSettings = async () => {
      let writable = false;
      try {
        const serializedSettings = await AsyncStorage.getItem(
          ASSISTANT_SETTINGS_STORAGE_KEY,
        );
        if (!active) {
          return;
        }
        if (serializedSettings !== null) {
          const storedSettings: unknown = JSON.parse(serializedSettings);
          if (!isAssistantSettings(storedSettings)) {
            throw new Error(
              'As configurações salvas do Assistente são inválidas.',
            );
          }
          setFuelEfficiencyInput(storedSettings.fuelEfficiencyInput);
          setFuelPriceInput(storedSettings.fuelPriceInput);
          setOilChangeIntervalInput(storedSettings.oilChangeIntervalInput);
          setOilPriceInput(storedSettings.oilPriceInput);
          fareSignalEnabledRef.current = storedSettings.fareSignalEnabled;
          automaticPaymentCollectionEnabledRef.current =
            storedSettings.automaticPaymentCollectionEnabled;
          setFareSignalEnabled(storedSettings.fareSignalEnabled);
          setAutomaticPaymentCollectionEnabled(
            storedSettings.automaticPaymentCollectionEnabled,
          );
        }
        writable = true;
      } catch (error) {
        if (active) {
          setAssistantSettingsError(getErrorMessage(error));
        }
      } finally {
        if (active) {
          assistantSettingsReadyRef.current = true;
          setAssistantSettingsReady(true);
          setAssistantSettingsWritable(writable);
        }
      }
    };
    loadAssistantSettings();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!assistantSettingsReady || !assistantSettingsWritable) {
      return;
    }
    assistantSettingsSaveQueueRef.current =
      assistantSettingsSaveQueueRef.current
        .then(() =>
          AsyncStorage.setItem(
            ASSISTANT_SETTINGS_STORAGE_KEY,
            JSON.stringify(assistantSettings),
          ),
        )
        .then(() => setAssistantSettingsError(null))
        .catch(error => setAssistantSettingsError(getErrorMessage(error)));
  }, [assistantSettings, assistantSettingsReady, assistantSettingsWritable]);

  const loadPaymentQr = useCallback(async (amount: number | null) => {
    const requestId = paymentQrRequestRef.current + 1;
    paymentQrRequestRef.current = requestId;
    setPaymentQrLoading(true);
    setPaymentQrError(null);
    try {
      const qr = await screenMonitor.generatePixQr(amount);
      if (paymentQrRequestRef.current === requestId) {
        setPaymentQr(qr);
      }
      return paymentQrRequestRef.current === requestId;
    } catch (error) {
      if (paymentQrRequestRef.current === requestId) {
        setPaymentQr(null);
        setPaymentQrError(getErrorMessage(error));
      }
      return false;
    } finally {
      if (paymentQrRequestRef.current === requestId) {
        setPaymentQrLoading(false);
      }
    }
  }, []);

  const requestPaymentPrompt = useCallback(
    async (suggestedFare: string) => {
      if (paymentPromptOpenRef.current) {
        return;
      }
      paymentPromptOpenRef.current = true;
      try {
        await screenMonitor.bringToForeground();
        setPaymentSuggestedFare(suggestedFare);
        setPaymentAmountInput('');
        setPaymentCurrentAmount(null);
        setPaymentEntryVisible(false);
        setPaymentAmountError(null);
        setPaymentPromptVisible(true);
        await loadPaymentQr(null);
      } catch (error) {
        paymentPromptOpenRef.current = false;
        throw error;
      }
    },
    [loadPaymentQr],
  );

  const closePaymentPrompt = useCallback(() => {
    Keyboard.dismiss();
    paymentQrRequestRef.current += 1;
    paymentPromptOpenRef.current = false;
    setPaymentPromptVisible(false);
    setPaymentSuggestedFare('');
    setPaymentAmountInput('');
    setPaymentCurrentAmount(null);
    setPaymentEntryVisible(false);
    setPaymentQr(null);
    setPaymentQrError(null);
    setPaymentAmountError(null);
    setPaymentQrLoading(false);
  }, []);

  const selectPaymentAmount = useCallback(
    async (amount: number | null) => {
      if (amount === null) {
        setPaymentAmountError('Informe um valor válido.');
        return;
      }
      Keyboard.dismiss();
      const qrGenerated = await loadPaymentQr(amount);
      if (qrGenerated) {
        setPaymentCurrentAmount(amount);
        setPaymentAmountError(null);
        setPaymentEntryVisible(false);
      }
    },
    [loadPaymentQr],
  );

  const confirmPayment = async () => {
    if (paymentCurrentAmount === null) {
      setPaymentQrError('Informe o valor para confirmar o pagamento.');
      return;
    }
    setPaymentSaving(true);
    try {
      const payment = await screenMonitor.recordPayment(paymentCurrentAmount);
      setPayments(current => mergePaymentRecords([payment], current));
      setPaymentDataError(null);
      closePaymentPrompt();
    } catch (error) {
      setPaymentQrError(getErrorMessage(error));
    } finally {
      setPaymentSaving(false);
    }
  };

  useEffect(() => {
    if (!paymentPromptVisible) {
      paymentStatusOpacity.setValue(1);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(paymentStatusOpacity, {
          toValue: 0.55,
          duration: 850,
          useNativeDriver: true,
        }),
        Animated.timing(paymentStatusOpacity, {
          toValue: 1,
          duration: 850,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [paymentPromptVisible, paymentStatusOpacity]);

  useEffect(() => {
    const unsubscribeMovement = movementMonitor.subscribe(setMovementStatus);
    const unsubscribeOdometer = odometer.subscribe(setOdometerStatus);
    const unsubscribePayments = screenMonitor.isAvailable
      ? screenMonitor.subscribePayments(payment => {
          setPayments(current => mergePaymentRecords([payment], current));
        })
      : () => {};
    return () => {
      unsubscribeMovement();
      unsubscribeOdometer();
      unsubscribePayments();
    };
  }, []);

  useEffect(() => {
    if (!screenMonitor.isAvailable) {
      return;
    }

    let stream: ReturnType<typeof connectMonitorStream> | null = null;
    stream = connectMonitorStream((state, message) => {
      setStreamState({ state, message });
      if (state === 'connected' && latestScreenRef.current) {
        stream?.publish(latestScreenRef.current);
      }
    });
    const unsubscribe = screenMonitor.subscribe(
      (observation: ScreenObservation) => {
        const normalized = normalizeScreen(observation);
        const identified: IdentifiedScreen = {
          ...normalized,
          screenDetection: identifyScreen(normalized),
        };
        const screenId = identified.screenDetection?.id ?? null;
        if (
          assistantSettingsReadyRef.current &&
          automaticPaymentCollectionEnabledRef.current &&
          screenId === 'ride-completion' &&
          previousScreenIdRef.current !== 'ride-completion'
        ) {
          const extractedFare =
            identified.screenDetection?.extractedData.rideValue?.[0] ?? '';
          const suggestedFare =
            extractedFare &&
            identified.elements.some(
              element =>
                element.source === 'ocr' &&
                element.text
                  .replace(/\s+/g, '')
                  .includes(extractedFare.replace(/\s+/g, '')),
            )
              ? extractedFare
              : '';
          requestPaymentPrompt(suggestedFare).catch(error =>
            setStatusError(getErrorMessage(error)),
          );
        }
        previousScreenIdRef.current = screenId;

        const nextFareSignal =
          identified.screenDetection?.id === 'ride-offer'
            ? calculateFareSignal(
                identified.screenDetection.extractedData,
                driverRatePerKmRef.current,
                vehicleCostSettingsRef.current ?? undefined,
              )
            : null;
        syncFareSignal(nextFareSignal);
        latestScreenRef.current = identified;
        stream?.publish(identified);
      },
    );
    refreshStatus();
    refreshPaymentData();
    screenMonitor
      .getFareRatePerKm()
      .then(rate => {
        driverRatePerKmRef.current = rate;
        setDriverRatePerKm(rate);
        setDriverRateInput(
          rate.toLocaleString('pt-BR', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }),
        );
        setDriverRateReady(true);
        const latestScreen = latestScreenRef.current;
        const extractedData =
          latestScreen?.screenDetection?.id === 'ride-offer'
            ? latestScreen.screenDetection.extractedData
            : null;
        syncFareSignal(
          extractedData
            ? calculateFareSignal(
                extractedData,
                rate,
                vehicleCostSettingsRef.current ?? undefined,
              )
            : null,
        );
      })
      .catch(error => {
        setDriverRateError(getErrorMessage(error));
        setDriverRateReady(true);
      });
    if (screenMonitor.isAvailable) {
      screenMonitor
        .getDailyGoal()
        .then(goal => {
          setDailyGoal(goal);
          setDailyGoalInput(
            goal === null
              ? ''
              : goal.toLocaleString('pt-BR', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                }),
          );
        })
        .catch(error => setDailyGoalError(getErrorMessage(error)));
    }

    const appStateSubscription = AppState.addEventListener(
      'change',
      (nextState: AppStateStatus) => {
        if (nextState === 'active') {
          setClockNow(Date.now());
          refreshStatus();
          refreshPaymentData();
        }
      },
    );

    return () => {
      unsubscribe();
      appStateSubscription.remove();
      stream.close();
    };
  }, [refreshPaymentData, refreshStatus, requestPaymentPrompt, syncFareSignal]);

  useEffect(() => {
    const timer = setInterval(
      () => setClockNow(Date.now()),
      odometerStatus.running ? 1000 : 60_000,
    );
    return () => clearInterval(timer);
  }, [odometerStatus.running]);

  useEffect(() => {
    const extractedData =
      latestScreenRef.current?.screenDetection?.id === 'ride-offer'
        ? latestScreenRef.current.screenDetection.extractedData
        : null;
    syncFareSignal(
      extractedData
        ? calculateFareSignal(
            extractedData,
            driverRatePerKmRef.current,
            vehicleCostSettings ?? undefined,
          )
        : null,
    );
  }, [
    assistantSettingsReady,
    fareSignalEnabled,
    syncFareSignal,
    vehicleCostSettings,
  ]);

  const openAccessibilitySettings = async () => {
    setBusy(true);
    try {
      await screenMonitor.openAccessibilitySettings();
      setStatusError(null);
    } catch (error) {
      setStatusError(getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleMonitoring = async () => {
    if (!status) {
      return;
    }
    setBusy(true);
    try {
      await screenMonitor.setMonitoring(!status.monitoring);
      await refreshStatus();
    } catch (error) {
      setStatusError(getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleMovementDetection = async () => {
    setMovementBusy(true);
    try {
      if (movementEnabled) {
        await movementMonitor.stop();
        setMovementEnabled(false);
      } else {
        await movementMonitor.start();
        setMovementEnabled(true);
      }
    } catch (error) {
      setStatusError(getErrorMessage(error));
    } finally {
      setMovementBusy(false);
    }
  };

  const startOdometer = async () => {
    setOdometerBusy(true);
    try {
      await odometer.start();
      setOdometerElapsedMs(0);
      setOdometerStartedAt(Date.now());
      setOdometerError(null);
    } catch (error) {
      setOdometerError(getErrorMessage(error));
    } finally {
      setOdometerBusy(false);
    }
  };

  const stopOdometer = async () => {
    setOdometerBusy(true);
    try {
      await odometer.stop();
      if (odometerStartedAt !== null) {
        setOdometerElapsedMs(
          current => current + Math.max(0, Date.now() - odometerStartedAt),
        );
        setOdometerStartedAt(null);
      }
      setOdometerError(null);
    } catch (error) {
      setOdometerError(getErrorMessage(error));
    } finally {
      setOdometerBusy(false);
    }
  };

  const clearOdometer = async () => {
    setOdometerBusy(true);
    try {
      await odometer.clear();
      setOdometerElapsedMs(0);
      setOdometerStartedAt(odometerStatus.running ? Date.now() : null);
      setOdometerError(null);
    } catch (error) {
      setOdometerError(getErrorMessage(error));
    } finally {
      setOdometerBusy(false);
    }
  };

  const saveDriverRate = async () => {
    const normalizedRate = driverRateInput.trim().replace(',', '.');
    const rate = Number(normalizedRate);
    if (
      !/^\d+(?:[.,]\d{1,2})?$/.test(driverRateInput.trim()) ||
      !Number.isFinite(rate) ||
      rate <= 0 ||
      rate > 1000
    ) {
      setDriverRateError(
        'Informe uma tarifa maior que zero e até R$ 1.000,00/km.',
      );
      return;
    }

    setDriverRateBusy(true);
    try {
      await screenMonitor.setFareRatePerKm(rate);
      driverRatePerKmRef.current = rate;
      setDriverRatePerKm(rate);
      setDriverRateInput(
        rate.toLocaleString('pt-BR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
      );
      setDriverRateError(null);

      const latestScreen = latestScreenRef.current;
      const extractedData =
        latestScreen?.screenDetection?.id === 'ride-offer'
          ? latestScreen.screenDetection.extractedData
          : null;
      const nextFareSignal = extractedData
        ? calculateFareSignal(
            extractedData,
            rate,
            vehicleCostSettingsRef.current ?? undefined,
          )
        : null;
      syncFareSignal(nextFareSignal);
    } catch (error) {
      setDriverRateError(getErrorMessage(error));
    } finally {
      setDriverRateBusy(false);
    }
  };

  const saveDailyGoal = async () => {
    const input = dailyGoalInput.trim();
    const normalized = input.includes(',')
      ? input.replace(/\./g, '').replace(',', '.')
      : input;
    const goal = input === '' ? null : Number(normalized);
    if (
      goal !== null &&
      (!Number.isFinite(goal) || goal <= 0 || goal > 1_000_000)
    ) {
      setDailyGoalError(
        'Informe uma meta maior que zero e até R$ 1.000.000,00.',
      );
      return;
    }

    setDailyGoalBusy(true);
    try {
      await screenMonitor.setDailyGoal(goal);
      setDailyGoal(goal);
      setDailyGoalInput(
        goal === null
          ? ''
          : goal.toLocaleString('pt-BR', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }),
      );
      setDailyGoalError(null);
    } catch (error) {
      setDailyGoalError(getErrorMessage(error));
    } finally {
      setDailyGoalBusy(false);
    }
  };

  const savePaymentPresets = async (nextPresets: number[]) => {
    try {
      await screenMonitor.setPaymentPresets(nextPresets);
      setPaymentPresets(nextPresets);
      setPaymentDataError(null);
      return true;
    } catch (error) {
      setPaymentDataError(getErrorMessage(error));
      return false;
    }
  };

  const addPaymentPreset = async () => {
    const amount = parseAmount(paymentPresetInput);
    if (amount === null) {
      setPaymentDataError('Informe um valor válido maior que zero.');
      return;
    }
    if (paymentPresets.some(preset => preset === amount)) {
      setPaymentDataError('Esse atalho já está cadastrado.');
      return;
    }
    if (await savePaymentPresets([...paymentPresets, amount])) {
      setPaymentPresetInput('');
    }
  };

  const addManualPayment = async () => {
    try {
      await requestPaymentPrompt('');
      setPaymentDataError(null);
    } catch (error) {
      setPaymentDataError(getErrorMessage(error));
    }
  };

  const choosePaymentDate = (field: 'start' | 'end') => {
    const currentDate = field === 'start' ? paymentStartDate : paymentEndDate;
    const [year, month] = currentDate.split('-').map(Number);
    setCalendarMonth(new Date(year, month - 1, 1));
    setDatePickerField(field);
  };

  const selectPaymentDate = (day: number) => {
    if (datePickerField === null) {
      return;
    }
    const selectedDate = getLocalDateValue(
      new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), day),
    );
    if (datePickerField === 'start') {
      setPaymentStartDate(selectedDate);
      if (selectedDate > paymentEndDate) {
        setPaymentEndDate(selectedDate);
      }
    } else {
      setPaymentEndDate(selectedDate);
      if (selectedDate < paymentStartDate) {
        setPaymentStartDate(selectedDate);
      }
    }
    setPaymentDataError(null);
    setDatePickerField(null);
  };

  const deletePayment = async (timestamp: number) => {
    try {
      await screenMonitor.deletePayment(timestamp);
      setPayments(current =>
        current.filter(payment => payment.timestamp !== timestamp),
      );
      setPaymentDataError(null);
    } catch (error) {
      setPaymentDataError(getErrorMessage(error));
    }
  };

  const savePixConfig = async () => {
    setPixConfigBusy(true);
    try {
      await screenMonitor.setPixConfig(pixKeyInput, pixNameInput, pixCityInput);
      setPaymentDataError(null);
    } catch (error) {
      setPaymentDataError(getErrorMessage(error));
    } finally {
      setPixConfigBusy(false);
    }
  };

  const markAssistantSettingsChanged = () => {
    setAssistantSettingsWritable(true);
    setAssistantSettingsError(null);
  };
  const updateFuelEfficiencyInput = (value: string) => {
    markAssistantSettingsChanged();
    setFuelEfficiencyInput(value);
  };
  const updateFuelPriceInput = (value: string) => {
    markAssistantSettingsChanged();
    setFuelPriceInput(value);
  };
  const updateOilChangeIntervalInput = (value: string) => {
    markAssistantSettingsChanged();
    setOilChangeIntervalInput(value);
  };
  const updateOilPriceInput = (value: string) => {
    markAssistantSettingsChanged();
    setOilPriceInput(value);
  };
  const updateFareSignalEnabled = (enabled: boolean) => {
    markAssistantSettingsChanged();
    fareSignalEnabledRef.current = enabled;
    setFareSignalEnabled(enabled);
    if (!enabled) {
      syncFareSignal(null);
    }
  };
  const updateAutomaticPaymentCollectionEnabled = (enabled: boolean) => {
    markAssistantSettingsChanged();
    automaticPaymentCollectionEnabledRef.current = enabled;
    setAutomaticPaymentCollectionEnabled(enabled);
  };

  const accessibilityEnabled = status?.accessibilityEnabled ?? false;
  const monitoring = status?.monitoring ?? false;
  const filteredPayments = payments.filter(payment => {
    const paymentDate = getLocalDateValue(new Date(payment.timestamp));
    return paymentDate >= paymentStartDate && paymentDate <= paymentEndDate;
  });
  const filteredPaymentTotal = filteredPayments.reduce(
    (total, payment) => total + payment.amount,
    0,
  );
  const todayDate = getLocalDateValue(new Date());
  const todayEarnings = payments
    .filter(
      payment => getLocalDateValue(new Date(payment.timestamp)) === todayDate,
    )
    .reduce((total, payment) => total + payment.amount, 0);
  const recentPayments = payments.slice(0, 3);
  const elapsedTripMs =
    odometerElapsedMs +
    (odometerStartedAt === null
      ? 0
      : Math.max(0, clockNow - odometerStartedAt));
  const tripDistanceKm = odometerStatus.distanceMeters / 1000;
  const tripGrossEstimate = tripDistanceKm * driverRatePerKm;
  const tripVehicleCosts = vehicleCostSettings
    ? calculateVehicleCosts(tripDistanceKm, vehicleCostSettings)
    : null;
  const tripNetEstimate =
    tripGrossEstimate - (tripVehicleCosts?.totalVehicleCost ?? 0);
  const selectTab = (tab: AppTab) => {
    const index = appTabs.indexOf(tab);
    setActiveTab(tab);
    pagesRef.current?.scrollTo({ x: index * windowSize.width, animated: true });
  };
  const suggestedPaymentAmount = parsePaymentAmount(paymentSuggestedFare);
  const promptPaymentPresets = [
    ...(suggestedPaymentAmount === null ? [] : [suggestedPaymentAmount]),
    ...paymentPresets.filter(value => value !== suggestedPaymentAmount),
  ];
  const paymentQrSize = Math.max(180, Math.min(windowSize.width - 68, 420));
  const calendarDays: Array<number | null> = [
    ...Array.from({ length: calendarMonth.getDay() }, () => null),
    ...Array.from(
      {
        length: new Date(
          calendarMonth.getFullYear(),
          calendarMonth.getMonth() + 1,
          0,
        ).getDate(),
      },
      (_, index) => index + 1,
    ),
  ];
  const selectedCalendarDate =
    datePickerField === 'start' ? paymentStartDate : paymentEndDate;

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.header}>
        <Text style={styles.eyebrow}>COPILOTO · SUA JORNADA</Text>
        <Text style={styles.title}>{appTabLabels[activeTab]}</Text>
      </View>
      <View style={styles.tabBar}>
        {appTabs.map(tab => (
          <TabButton
            key={tab}
            icon={tab}
            label={appTabLabels[tab]}
            selected={activeTab === tab}
            onPress={() => selectTab(tab)}
          />
        ))}
      </View>
      <ScrollView
        ref={pagesRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={event => {
          const index = Math.round(
            event.nativeEvent.contentOffset.x / windowSize.width,
          );
          setActiveTab(appTabs[index] ?? 'home');
        }}
        style={styles.pages}
      >
        <View style={{ width: windowSize.width }}>
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.metricsCard}>
              <View style={styles.metricsHeader}>
                <View>
                  <Text style={styles.sectionTitle}>Resumo de hoje</Text>
                  <Text style={styles.mutedText}>Seus ganhos do dia</Text>
                </View>
                <Pressable
                  accessibilityLabel={
                    valuesVisible ? 'Ocultar valores' : 'Mostrar valores'
                  }
                  accessibilityRole="button"
                  onPress={() => setValuesVisible(value => !value)}
                  style={styles.eyeButton}
                >
                  <SvgIcon
                    name={valuesVisible ? 'eye' : 'eyeOff'}
                    color={colors.accent}
                    size={22}
                  />
                </Pressable>
              </View>
              <Text style={styles.dailyEarningsValue}>
                {valuesVisible ? formatCurrency(todayEarnings) : '••••••'}
              </Text>
              <View style={styles.metricDivider} />
              <View style={styles.metricGrid}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => selectTab('settings')}
                  style={styles.metricItem}
                >
                  <Text style={styles.metricLabel}>Meta do dia</Text>
                  <Text style={styles.metricValue}>
                    {valuesVisible
                      ? dailyGoal === null
                        ? 'Definir meta'
                        : formatCurrency(dailyGoal)
                      : '••••••'}
                  </Text>
                </Pressable>
                <View style={styles.metricItem}>
                  <Text style={styles.metricLabel}>Tarifa configurada</Text>
                  <Text style={styles.metricValue}>
                    {valuesVisible
                      ? `${formatCurrency(driverRatePerKm)}/km`
                      : '••••••'}
                  </Text>
                </View>
              </View>
              {dailyGoal !== null && valuesVisible ? (
                <View style={styles.goalProgressTrack}>
                  <View
                    style={[
                      styles.goalProgressValue,
                      {
                        width: `${Math.min(
                          100,
                          (todayEarnings / dailyGoal) * 100,
                        )}%`,
                      },
                    ]}
                  />
                </View>
              ) : null}
            </View>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Corridas recentes</Text>
              <Pressable onPress={() => selectTab('history')}>
                <Text style={styles.linkText}>Ver histórico</Text>
              </Pressable>
            </View>
            {recentPayments.length === 0 ? (
              <View style={styles.card}>
                <Text style={styles.body}>
                  Suas corridas confirmadas aparecerão aqui.
                </Text>
              </View>
            ) : (
              recentPayments.map(payment => (
                <View key={payment.timestamp} style={styles.paymentHistoryRow}>
                  <View style={styles.paymentHistoryCopy}>
                    <Text style={styles.paymentHistoryTitle}>
                      Corrida recebida
                    </Text>
                    <Text style={styles.mutedText}>
                      {new Date(payment.timestamp).toLocaleString('pt-BR')}
                    </Text>
                  </View>
                  <Text style={styles.paymentHistoryAmount}>
                    {valuesVisible ? formatCurrency(payment.amount) : '••••'}
                  </Text>
                </View>
              ))
            )}
            <ActionButton
              label="Adicionar recebimento"
              disabled={!screenMonitor.isAvailable || status === null || busy}
              onPress={addManualPayment}
            />
          </ScrollView>
        </View>

        <View style={{ width: windowSize.width }}>
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Histórico de corridas</Text>
              <Text style={styles.mutedText}>
                {filteredPayments.length}{' '}
                {filteredPayments.length === 1 ? 'corrida' : 'corridas'}
              </Text>
            </View>
            <ActionButton
              label="Adicionar corrida manualmente"
              disabled={!screenMonitor.isAvailable || status === null || busy}
              onPress={addManualPayment}
            />
            <View style={styles.paymentFilters}>
              <Pressable
                accessibilityLabel={`Data inicial ${formatDateValue(
                  paymentStartDate,
                )}`}
                accessibilityRole="button"
                onPress={() => choosePaymentDate('start')}
                style={styles.paymentDateInput}
              >
                <Text style={styles.paymentDateLabel}>De</Text>
                <Text style={styles.paymentDateValue}>
                  {formatDateValue(paymentStartDate)}
                </Text>
              </Pressable>
              <Pressable
                accessibilityLabel={`Data final ${formatDateValue(
                  paymentEndDate,
                )}`}
                accessibilityRole="button"
                onPress={() => choosePaymentDate('end')}
                style={styles.paymentDateInput}
              >
                <Text style={styles.paymentDateLabel}>Até</Text>
                <Text style={styles.paymentDateValue}>
                  {formatDateValue(paymentEndDate)}
                </Text>
              </Pressable>
            </View>
            <View style={styles.paymentTotal}>
              <Text style={styles.paymentTotalLabel}>Total no período</Text>
              <Text style={styles.paymentTotalValue}>
                {formatCurrency(filteredPaymentTotal)}
              </Text>
            </View>
            {paymentDataError ? (
              <View style={[styles.card, styles.errorCard]}>
                <Text style={styles.errorText}>{paymentDataError}</Text>
              </View>
            ) : null}
            {filteredPayments.length === 0 ? (
              <View style={styles.card}>
                <Text style={styles.body}>
                  {payments.length === 0
                    ? 'As corridas confirmadas aparecerão aqui.'
                    : 'Nenhuma corrida corresponde ao período selecionado.'}
                </Text>
              </View>
            ) : (
              filteredPayments.map(payment => (
                <View key={payment.timestamp} style={styles.paymentHistoryRow}>
                  <View style={styles.paymentHistoryCopy}>
                    <Text style={styles.paymentHistoryTitle}>
                      Corrida recebida
                    </Text>
                    <Text style={styles.mutedText}>
                      {new Date(payment.timestamp).toLocaleString('pt-BR')}
                    </Text>
                  </View>
                  <Text style={styles.paymentHistoryAmount}>
                    {formatCurrency(payment.amount)}
                  </Text>
                  <Pressable
                    accessibilityLabel="Excluir corrida do histórico"
                    accessibilityRole="button"
                    onPress={() => deletePayment(payment.timestamp)}
                    style={styles.paymentDeleteButton}
                  >
                    <Text style={styles.paymentDeleteText}>Excluir</Text>
                  </Pressable>
                </View>
              ))
            )}
          </ScrollView>
        </View>

        <View style={{ width: windowSize.width }}>
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.card}>
              <View style={styles.statusRow}>
                <Text style={styles.cardTitle}>Corrida em andamento</Text>
                <View
                  style={[
                    styles.odometerStatusPill,
                    odometerStatus.running && styles.odometerStatusPillActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.odometerStatusText,
                      odometerStatus.running && styles.odometerStatusTextActive,
                    ]}
                  >
                    {odometerStatus.running ? 'ATIVA' : 'PARADA'}
                  </Text>
                </View>
              </View>
              <Text style={styles.odometerDistance}>
                {(odometerStatus.distanceMeters / 1000).toFixed(3)} km
              </Text>
              <Text style={styles.mutedText}>Distância percorrida</Text>
              <View style={styles.tripMetrics}>
                <View style={styles.tripMetric}>
                  <Text style={styles.metricLabel}>Tempo percorrido</Text>
                  <Text style={styles.tripMetricValue}>
                    {formatDuration(elapsedTripMs)}
                  </Text>
                </View>
                <View style={styles.tripMetric}>
                  <Text style={styles.metricLabel}>Bruto estimado</Text>
                  <Text style={styles.tripMetricValue}>
                    {formatCurrency(tripGrossEstimate)}
                  </Text>
                  <Text style={styles.mutedText}>
                    {formatCurrency(driverRatePerKm)}/km
                  </Text>
                </View>
                <View style={styles.tripMetric}>
                  <Text style={styles.metricLabel}>Gastos do veículo</Text>
                  <Text style={styles.tripMetricValue}>
                    {tripVehicleCosts
                      ? formatCurrency(tripVehicleCosts.totalVehicleCost)
                      : 'Configure os custos'}
                  </Text>
                  {tripVehicleCosts ? (
                    <Text style={styles.mutedText}>
                      Gasolina {formatCurrency(tripVehicleCosts.fuelCost)} ·
                      Óleo {formatCurrency(tripVehicleCosts.oilCost)}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.tripMetric}>
                  <Text style={styles.metricLabel}>Líquido estimado</Text>
                  <Text style={styles.tripMetricValue}>
                    {vehicleCostSettings
                      ? formatCurrency(tripNetEstimate)
                      : 'Configure os custos'}
                  </Text>
                </View>
              </View>
              <Text style={styles.body}>
                {odometerStatus.running
                  ? odometerStatus.hasFix
                    ? 'GPS ativo; resumo atualizado durante o percurso.'
                    : 'Buscando a primeira posição GPS.'
                  : 'Inicie o odômetro para acompanhar uma corrida em tempo real.'}
              </Text>
              {odometerError ? (
                <Text style={styles.errorText}>{odometerError}</Text>
              ) : null}
              <ActionButton
                label="Iniciar corrida"
                disabled={odometerBusy || odometerStatus.running}
                onPress={startOdometer}
              />
              <ActionButton
                label="Encerrar corrida"
                disabled={odometerBusy || !odometerStatus.running}
                onPress={stopOdometer}
                secondary
              />
              <ActionButton
                label="Zerar odômetro"
                disabled={odometerBusy}
                onPress={clearOdometer}
                secondary
              />
              <Text style={styles.privacyNote}>
                Usa localização precisa. Leituras imprecisas e saltos
                improváveis são descartados.
              </Text>
            </View>
            {movementMonitor.isAvailable ? (
              <View style={styles.card}>
                <View style={styles.statusRow}>
                  <View
                    style={[
                      styles.statusDot,
                      movementStatus.state === 'moving'
                        ? styles.statusDotActive
                        : movementStatus.state === 'stopped'
                        ? styles.movementStoppedDot
                        : styles.statusDotInactive,
                    ]}
                  />
                  <Text style={styles.cardTitle}>
                    {movementStatus.state === 'moving'
                      ? 'Em movimento'
                      : movementStatus.state === 'stopped'
                      ? 'Parado'
                      : movementEnabled
                      ? 'Detectando movimento'
                      : 'Detecção pausada'}
                  </Text>
                </View>
                <Text style={styles.body}>
                  {movementEnabled
                    ? movementStatus.state === 'unknown'
                      ? 'Aguardando dados dos sensores ou do GPS.'
                      : `Identificação por ${
                          movementStatus.source === 'gps'
                            ? 'GPS'
                            : 'sensor de movimento do Android'
                        }.`
                    : 'Ative para identificar se o veículo está em movimento ou parado.'}
                </Text>
                <ActionButton
                  label={
                    movementEnabled
                      ? 'Pausar detecção'
                      : 'Iniciar detecção de movimento'
                  }
                  disabled={movementBusy}
                  onPress={toggleMovementDetection}
                  secondary={movementEnabled}
                />
              </View>
            ) : null}
          </ScrollView>
        </View>

        <View style={{ width: windowSize.width }}>
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Meta de ganhos do dia</Text>
              <Text style={styles.body}>
                Acompanhe seu progresso na tela inicial. Deixe em branco para
                remover a meta.
              </Text>
              <View style={styles.rateInputRow}>
                <Text style={styles.ratePrefix}>R$</Text>
                <TextInput
                  accessibilityLabel="Meta de ganhos do dia"
                  keyboardType="decimal-pad"
                  onChangeText={setDailyGoalInput}
                  placeholder="Ex.: 300,00"
                  placeholderTextColor={colors.muted}
                  value={dailyGoalInput}
                  style={styles.rateInput}
                />
              </View>
              {dailyGoalError ? (
                <Text style={styles.errorText}>{dailyGoalError}</Text>
              ) : null}
              <ActionButton
                label={dailyGoalBusy ? 'Salvando meta...' : 'Salvar meta'}
                disabled={dailyGoalBusy}
                onPress={saveDailyGoal}
              />
            </View>
            {!screenMonitor.isAvailable || Platform.OS !== 'android' ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Android necessário</Text>
                <Text style={styles.body}>
                  A captura de tela depende do serviço de acessibilidade do
                  Android. Esta função ainda não está disponível no iOS.
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Tarifa por quilômetro</Text>
                  <Text style={styles.body}>
                    Usada no valor sugerido do farol e na estimativa do
                    odômetro.
                  </Text>
                  <View style={styles.rateInputRow}>
                    <Text style={styles.ratePrefix}>R$</Text>
                    <TextInput
                      accessibilityLabel="Tarifa desejada por quilômetro"
                      editable={driverRateReady && !driverRateBusy}
                      keyboardType="decimal-pad"
                      onChangeText={setDriverRateInput}
                      value={driverRateInput}
                      style={styles.rateInput}
                    />
                    <Text style={styles.rateSuffix}>/km</Text>
                  </View>
                  {driverRateError ? (
                    <Text style={styles.errorText}>{driverRateError}</Text>
                  ) : null}
                  <ActionButton
                    label={
                      !driverRateReady
                        ? 'Carregando tarifa...'
                        : driverRateBusy
                        ? 'Salvando tarifa...'
                        : 'Salvar tarifa'
                    }
                    disabled={driverRateBusy || !driverRateReady}
                    onPress={saveDriverRate}
                  />
                </View>
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Custos do veículo</Text>
                  <Text style={styles.body}>
                    Estes valores estimam gasolina e óleo por quilômetro e são
                    usados para calcular o líquido da corrida e a nota do farol.
                  </Text>
                  <View style={styles.vehicleCostFields}>
                    <VehicleCostInput
                      accessibilityLabel="Rendimento do veículo em quilômetros por litro"
                      label="Rendimento médio"
                      placeholder="Ex.: 12"
                      suffix="km/L"
                      value={fuelEfficiencyInput}
                      editable={assistantSettingsReady}
                      onChangeText={updateFuelEfficiencyInput}
                    />
                    <VehicleCostInput
                      accessibilityLabel="Preço médio da gasolina na cidade"
                      label="Preço médio da gasolina na cidade"
                      placeholder="Ex.: 5,80"
                      prefix="R$"
                      value={fuelPriceInput}
                      editable={assistantSettingsReady}
                      onChangeText={updateFuelPriceInput}
                    />
                    <VehicleCostInput
                      accessibilityLabel="Intervalo de troca do óleo em quilômetros"
                      label="Intervalo de troca do óleo"
                      placeholder="Ex.: 5.000"
                      suffix="km"
                      value={oilChangeIntervalInput}
                      editable={assistantSettingsReady}
                      onChangeText={updateOilChangeIntervalInput}
                    />
                    <VehicleCostInput
                      accessibilityLabel="Preço médio do óleo por troca"
                      label="Preço médio do óleo por troca"
                      placeholder="Ex.: 180"
                      prefix="R$"
                      value={oilPriceInput}
                      editable={assistantSettingsReady}
                      onChangeText={updateOilPriceInput}
                    />
                  </View>
                  <Text style={styles.privacyNote}>
                    {!assistantSettingsReady
                      ? 'Carregando custos salvos...'
                      : vehicleCostSettings
                      ? 'Estimativas atualizadas em tempo real. Os valores ficam salvos localmente neste dispositivo.'
                      : 'Preencha os quatro campos para incluir os gastos na avaliação. Os valores serão salvos localmente.'}
                  </Text>
                </View>
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Atalhos de recebimento</Text>
                  <Text style={styles.body}>
                    Edite os valores rápidos exibidos na tela de recebimento.
                  </Text>
                  <View style={styles.presetInputRow}>
                    <Text style={styles.ratePrefix}>R$</Text>
                    <TextInput
                      accessibilityLabel="Novo atalho de recebimento"
                      keyboardType="decimal-pad"
                      onChangeText={setPaymentPresetInput}
                      placeholder="Ex.: 12,50"
                      placeholderTextColor={colors.muted}
                      value={paymentPresetInput}
                      style={styles.presetInput}
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={addPaymentPreset}
                      style={({ pressed }) => [
                        styles.presetAddButton,
                        pressed && styles.pressedButton,
                      ]}
                    >
                      <Text style={styles.presetAddButtonText}>Adicionar</Text>
                    </Pressable>
                  </View>
                  {paymentPresets.length === 0 ? (
                    <Text style={styles.mutedText}>
                      Nenhum atalho cadastrado.
                    </Text>
                  ) : (
                    <View style={styles.presetList}>
                      {paymentPresets.map(preset => (
                        <View key={preset} style={styles.presetChip}>
                          <Text style={styles.presetChipText}>
                            {formatCurrency(preset)}
                          </Text>
                          <Pressable
                            accessibilityLabel={`Remover atalho ${formatCurrency(
                              preset,
                            )}`}
                            accessibilityRole="button"
                            onPress={() =>
                              savePaymentPresets(
                                paymentPresets.filter(
                                  value => value !== preset,
                                ),
                              )
                            }
                            style={styles.presetRemoveButton}
                          >
                            <SvgIcon
                              name="close"
                              color={colors.muted}
                              size={16}
                            />
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  )}
                  {paymentDataError ? (
                    <Text style={styles.errorText}>{paymentDataError}</Text>
                  ) : null}
                </View>
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Recebimento Pix</Text>
                  <View style={styles.pixConfigFields}>
                    <TextInput
                      accessibilityLabel="Chave Pix"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={77}
                      onChangeText={setPixKeyInput}
                      placeholder="Chave Pix"
                      placeholderTextColor={colors.muted}
                      value={pixKeyInput}
                      style={styles.pixConfigInput}
                    />
                    <TextInput
                      accessibilityLabel="Nome do recebedor Pix"
                      maxLength={25}
                      onChangeText={setPixNameInput}
                      placeholder="Nome do recebedor"
                      placeholderTextColor={colors.muted}
                      value={pixNameInput}
                      style={styles.pixConfigInput}
                    />
                    <TextInput
                      accessibilityLabel="Cidade do recebedor Pix"
                      autoCapitalize="characters"
                      maxLength={15}
                      onChangeText={setPixCityInput}
                      placeholder="Cidade"
                      placeholderTextColor={colors.muted}
                      value={pixCityInput}
                      style={styles.pixConfigInput}
                    />
                  </View>
                  {paymentDataError ? (
                    <Text style={styles.errorText}>{paymentDataError}</Text>
                  ) : null}
                  <ActionButton
                    label={pixConfigBusy ? 'Salvando...' : 'Salvar dados Pix'}
                    disabled={pixConfigBusy}
                    onPress={savePixConfig}
                    secondary
                  />
                </View>
                <View style={styles.card}>
                  <Text style={styles.cardTitle}>Assistente</Text>
                  <View style={styles.assistantPreview}>
                    <View style={styles.assistantPreviewTraffic}>
                      <View style={styles.assistantPreviewLight} />
                      <View style={styles.assistantPreviewLight} />
                      <View
                        style={[
                          styles.assistantPreviewLight,
                          styles.assistantPreviewLightActive,
                        ]}
                      />
                    </View>
                    <View style={styles.assistantPreviewContent}>
                      <Text style={styles.assistantPreviewEyebrow}>
                        EXEMPLO · FAROL DE VALORES
                      </Text>
                      <Text style={styles.assistantPreviewFare}>
                        R$ 18,50 · 8,4 km
                      </Text>
                      <Text style={styles.mutedText}>
                        Gasolina R$ 2,10 · Óleo R$ 0,35
                      </Text>
                      <Text style={styles.assistantPreviewNet}>
                        Líquido R$ 16,05 · BOA
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.mutedText}>
                    Prévia ilustrativa do cartão que aparece sobre o app de
                    motorista. Toque no cartão real para fechá-lo.
                  </Text>
                  <AssistantSettingToggle
                    accessibilityLabel="Ligar ou desligar farol de valores"
                    label="Farol de valores"
                    description="Exibe a avaliação e os custos da corrida sobre o app de motorista."
                    value={fareSignalEnabled}
                    disabled={!assistantSettingsReady}
                    onValueChange={updateFareSignalEnabled}
                  />
                  <View style={styles.assistantToggleDivider} />
                  <AssistantSettingToggle
                    accessibilityLabel="Ligar ou desligar coleta automática de pagamento"
                    label="Coleta automática de pagamento"
                    description="Abre a tela de recebimento ao detectar o fim de uma corrida."
                    value={automaticPaymentCollectionEnabled}
                    disabled={!assistantSettingsReady}
                    onValueChange={updateAutomaticPaymentCollectionEnabled}
                  />
                  {assistantSettingsError ? (
                    <Text style={styles.errorText}>
                      Erro ao acessar as configurações locais:{' '}
                      {assistantSettingsError}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.card}>
                  <View style={styles.statusRow}>
                    <View
                      style={[
                        styles.statusDot,
                        monitoring && accessibilityEnabled
                          ? styles.statusDotActive
                          : styles.statusDotInactive,
                      ]}
                    />
                    <Text style={styles.cardTitle}>
                      {monitoring && accessibilityEnabled
                        ? 'Monitoramento ativo'
                        : 'Monitoramento pausado'}
                    </Text>
                  </View>
                  <Text style={styles.body}>
                    {accessibilityEnabled
                      ? 'A permissão de acessibilidade está habilitada neste dispositivo.'
                      : 'Habilite o serviço do Copiloto nas configurações de acessibilidade do Android.'}
                  </Text>
                  {!accessibilityEnabled ? (
                    <ActionButton
                      label="Abrir configurações de acessibilidade"
                      disabled={busy}
                      onPress={openAccessibilitySettings}
                    />
                  ) : (
                    <ActionButton
                      label={monitoring ? 'Pausar captura' : 'Iniciar captura'}
                      disabled={busy || status === null}
                      onPress={toggleMonitoring}
                      secondary={monitoring}
                    />
                  )}
                  <Text style={styles.privacyNote}>
                    A captura só começa após sua ativação. O OCR é processado no
                    dispositivo; com o painel WebSocket conectado, o texto
                    reconhecido é transmitido ao servidor configurado. O app não
                    persiste capturas.
                  </Text>
                  {status?.targetPackages.length ? (
                    <Text style={styles.mutedText}>
                      Pacotes monitorados: {status.targetPackages.join(', ')}
                    </Text>
                  ) : null}
                </View>
                {statusError ? (
                  <View style={[styles.card, styles.errorCard]}>
                    <Text style={styles.errorText}>{statusError}</Text>
                  </View>
                ) : null}
                <View style={styles.streamStatus}>
                  <View
                    style={[
                      styles.statusDot,
                      streamState.state === 'connected'
                        ? styles.statusDotActive
                        : styles.statusDotInactive,
                    ]}
                  />
                  <View style={styles.streamStatusCopy}>
                    <Text style={styles.streamStatusTitle}>
                      Painel WebSocket: {getStreamStateLabel(streamState.state)}
                    </Text>
                    <Text style={styles.mutedText}>
                      {streamState.message ??
                        (streamState.state === 'disabled'
                          ? 'Configure a URL em src/config/monitorServer.ts.'
                          : 'As telas capturadas também serão enviadas ao painel web.')}
                    </Text>
                  </View>
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </ScrollView>
      <Modal
        animationType="fade"
        onRequestClose={() => setDatePickerField(null)}
        transparent
        visible={datePickerField !== null}
      >
        <View style={styles.calendarOverlay}>
          <Pressable
            accessibilityLabel="Fechar calendário"
            accessibilityRole="button"
            onPress={() => setDatePickerField(null)}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              styles.calendarCard,
              { width: Math.min(windowSize.width - 40, 390) },
            ]}
          >
            <Text style={styles.calendarTitle}>
              {datePickerField === 'start' ? 'Data inicial' : 'Data final'}
            </Text>
            <View style={styles.calendarMonthHeader}>
              <Pressable
                accessibilityLabel="Mês anterior"
                accessibilityRole="button"
                onPress={() =>
                  setCalendarMonth(
                    current =>
                      new Date(
                        current.getFullYear(),
                        current.getMonth() - 1,
                        1,
                      ),
                  )
                }
                style={styles.calendarArrow}
              >
                <SvgIcon name="chevronLeft" color={colors.ink} size={20} />
              </Pressable>
              <Text style={styles.calendarMonth}>
                {calendarMonth.toLocaleDateString('pt-BR', {
                  month: 'long',
                  year: 'numeric',
                })}
              </Text>
              <Pressable
                accessibilityLabel="Próximo mês"
                accessibilityRole="button"
                onPress={() =>
                  setCalendarMonth(
                    current =>
                      new Date(
                        current.getFullYear(),
                        current.getMonth() + 1,
                        1,
                      ),
                  )
                }
                style={styles.calendarArrow}
              >
                <SvgIcon name="chevronRight" color={colors.ink} size={20} />
              </Pressable>
            </View>
            <View style={styles.calendarGrid}>
              {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((weekday, index) => (
                <View key={`${weekday}-${index}`} style={styles.calendarCell}>
                  <Text style={styles.calendarWeekday}>{weekday}</Text>
                </View>
              ))}
              {calendarDays.map((day, index) => {
                if (day === null) {
                  return (
                    <View key={`empty-${index}`} style={styles.calendarCell} />
                  );
                }
                const dayDate = getLocalDateValue(
                  new Date(
                    calendarMonth.getFullYear(),
                    calendarMonth.getMonth(),
                    day,
                  ),
                );
                const selected = dayDate === selectedCalendarDate;
                return (
                  <Pressable
                    key={day}
                    accessibilityLabel={`Selecionar dia ${day}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => selectPaymentDate(day)}
                    style={[
                      styles.calendarCell,
                      styles.calendarDay,
                      selected && styles.selectedCalendarDay,
                    ]}
                  >
                    <Text
                      style={[
                        styles.calendarDayText,
                        selected && styles.selectedCalendarDayText,
                      ]}
                    >
                      {day}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ActionButton
              label="Cancelar"
              disabled={false}
              onPress={() => setDatePickerField(null)}
              secondary
            />
          </View>
        </View>
      </Modal>
      <Modal
        animationType="fade"
        onRequestClose={() => {
          if (!paymentSaving) {
            closePaymentPrompt();
          }
        }}
        statusBarTranslucent={false}
        transparent
        visible={paymentPromptVisible}
      >
        <View style={styles.paymentModalRoot}>
          <Pressable
            accessibilityLabel="Cancelar recebimento"
            accessibilityRole="button"
            disabled={paymentSaving}
            onPress={closePaymentPrompt}
            style={StyleSheet.absoluteFill}
          />
          <ScrollView
            contentContainerStyle={styles.paymentModalScroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                styles.paymentModalCard,
                {
                  maxHeight: windowSize.height - 64,
                  width: Math.min(windowSize.width - 32, 500),
                },
              ]}
            >
              <Animated.Text
                style={[
                  styles.paymentModalStatus,
                  { opacity: paymentStatusOpacity },
                ]}
              >
                {paymentCurrentAmount === null
                  ? 'Aguardando pagamento...'
                  : `Receber ${formatCurrency(paymentCurrentAmount)}`}
              </Animated.Text>

              {paymentEntryVisible ? (
                <View style={styles.paymentEntryPanel}>
                  <View style={styles.paymentAmountRow}>
                    <Text style={styles.paymentAmountPrefix}>R$</Text>
                    <TextInput
                      ref={paymentAmountInputRef}
                      accessibilityLabel="Valor a receber"
                      keyboardType="decimal-pad"
                      onChangeText={setPaymentAmountInput}
                      onSubmitEditing={() =>
                        selectPaymentAmount(
                          parsePaymentAmount(paymentAmountInput),
                        )
                      }
                      placeholder="0,00"
                      placeholderTextColor={colors.muted}
                      returnKeyType="done"
                      value={paymentAmountInput}
                      style={styles.paymentAmountInput}
                    />
                    <Pressable
                      accessibilityLabel="Limpar valor"
                      accessibilityRole="button"
                      onPress={() => {
                        setPaymentAmountInput('');
                        setPaymentAmountError(null);
                      }}
                      style={styles.paymentAmountClear}
                    >
                      <SvgIcon name="close" color={colors.ink} size={18} />
                    </Pressable>
                  </View>
                  {paymentAmountError ? (
                    <Text style={styles.paymentModalError}>
                      {paymentAmountError}
                    </Text>
                  ) : null}
                  {paymentQrError ? (
                    <Text style={styles.paymentModalError}>
                      {paymentQrError}
                    </Text>
                  ) : null}
                  <ScrollView
                    contentContainerStyle={styles.paymentPresetRow}
                    horizontal
                    showsHorizontalScrollIndicator={false}
                  >
                    {promptPaymentPresets.map(amount => (
                      <Pressable
                        key={amount}
                        accessibilityRole="button"
                        onPress={() => selectPaymentAmount(amount)}
                        style={styles.paymentPresetButton}
                      >
                        <Text style={styles.paymentPresetButtonText}>
                          {formatCurrency(amount)}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  <ActionButton
                    label="Usar valor"
                    disabled={paymentQrLoading}
                    onPress={() =>
                      selectPaymentAmount(
                        parsePaymentAmount(paymentAmountInput),
                      )
                    }
                  />
                </View>
              ) : (
                <>
                  {paymentQr && !paymentQrLoading ? (
                    <Image
                      accessibilityLabel="QR Code Pix"
                      resizeMode="contain"
                      source={{ uri: paymentQr }}
                      style={[
                        styles.paymentQrImage,
                        { height: paymentQrSize, width: paymentQrSize },
                      ]}
                    />
                  ) : (
                    <View
                      style={[
                        styles.paymentQrPlaceholder,
                        { height: paymentQrSize, width: paymentQrSize },
                      ]}
                    >
                      <Text style={styles.paymentModalMessage}>
                        {paymentQrLoading
                          ? 'Gerando QR Code...'
                          : 'QR Code indisponível'}
                      </Text>
                    </View>
                  )}
                  {paymentQrError ? (
                    <Text style={styles.paymentModalError}>
                      {paymentQrError}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setPaymentEntryVisible(true);
                      setPaymentAmountError(null);
                      setTimeout(
                        () => paymentAmountInputRef.current?.focus(),
                        100,
                      );
                    }}
                    style={styles.paymentInformButton}
                  >
                    <Text style={styles.paymentInformText}>Informar valor</Text>
                  </Pressable>
                </>
              )}

              <ActionButton
                label={paymentSaving ? 'Salvando...' : 'Confirmar pagamento'}
                disabled={paymentSaving}
                onPress={confirmPayment}
              />
              <ActionButton
                label="Cancelar"
                disabled={paymentSaving}
                onPress={closePaymentPrompt}
                secondary
              />
            </View>
          </ScrollView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function getStreamStateLabel(state: MonitorStreamState) {
  switch (state) {
    case 'connected':
      return 'conectado';
    case 'connecting':
      return 'conectando';
    case 'disconnected':
      return 'desconectado; tentando reconectar';
    case 'error':
      return 'erro de conexão';
    case 'disabled':
      return 'não configurado';
  }
}

function formatCurrency(amount: number) {
  return `R$ ${amount.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map(value => String(value).padStart(2, '0'))
    .join(':');
}

function TabButton({
  icon,
  label,
  selected,
  onPress,
}: {
  icon: AppTab;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.tabButton,
        selected && styles.selectedTabButton,
        pressed && styles.pressedButton,
      ]}
    >
      <SvgIcon
        name={icon}
        color={selected ? colors.accent : colors.muted}
        size={20}
      />
      <Text
        numberOfLines={1}
        style={[styles.tabButtonText, selected && styles.selectedTabButtonText]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function VehicleCostInput({
  accessibilityLabel,
  label,
  value,
  onChangeText,
  placeholder,
  prefix,
  suffix,
  editable,
}: {
  accessibilityLabel: string;
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  prefix?: string;
  suffix?: string;
  editable: boolean;
}) {
  return (
    <View style={styles.vehicleCostField}>
      <Text style={styles.metricLabel}>{label}</Text>
      <View style={styles.vehicleCostInputRow}>
        {prefix ? <Text style={styles.ratePrefix}>{prefix}</Text> : null}
        <TextInput
          accessibilityLabel={accessibilityLabel}
          editable={editable}
          keyboardType="decimal-pad"
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          value={value}
          style={styles.vehicleCostInput}
        />
        {suffix ? <Text style={styles.rateSuffix}>{suffix}</Text> : null}
      </View>
    </View>
  );
}

function AssistantSettingToggle({
  accessibilityLabel,
  label,
  description,
  value,
  disabled,
  onValueChange,
}: {
  accessibilityLabel: string;
  label: string;
  description: string;
  value: boolean;
  disabled: boolean;
  onValueChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.assistantToggleRow}>
      <View style={styles.assistantToggleContent}>
        <Text style={styles.assistantToggleTitle}>{label}</Text>
        <Text style={styles.mutedText}>{description}</Text>
      </View>
      <Switch
        accessibilityLabel={accessibilityLabel}
        disabled={disabled}
        onValueChange={onValueChange}
        value={value}
        trackColor={{ false: '#D5DBD7', true: colors.accent }}
        thumbColor="#FFFFFF"
      />
    </View>
  );
}

function SvgIcon({
  name,
  color,
  size,
}: {
  name: AppTab | 'eye' | 'eyeOff' | 'close' | 'chevronLeft' | 'chevronRight';
  color: string;
  size: number;
}) {
  const paths: Record<
    AppTab | 'eye' | 'eyeOff' | 'close' | 'chevronLeft' | 'chevronRight',
    string
  > = {
    home: 'M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5M9 21v-7h6v7',
    history: 'M12 7v5l3 2',
    odometer: 'M4 19a9 9 0 1 1 16 0M12 12l4-4M7 19h10',
    settings:
      'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.6 2.8-.2-.1a1.7 1.7 0 0 0-1.9.2l-.2.1h-3.2l-.1-.2a1.7 1.7 0 0 0-1.5-1 1.7 1.7 0 0 0-1.5 1l-.1.2H6.3l-.2-.1a1.7 1.7 0 0 0-1.9-.2l-.2.1-1.6-2.8.1-.1a1.7 1.7 0 0 0 .3-1.9l-.1-.2v-3.2l.2-.1a1.7 1.7 0 0 0 1-1.5 1.7 1.7 0 0 0-1-1.5l-.2-.1V5.2l.1-.2a1.7 1.7 0 0 0 .2-1.9l-.1-.2 2.8-1.6.1.1a1.7 1.7 0 0 0 1.9.3l.2-.1h3.2l.1.2a1.7 1.7 0 0 0 1.5 1 1.7 1.7 0 0 0 1.5-1l.1-.2h3.2l.2.1a1.7 1.7 0 0 0 1.9.2l.2-.1 1.6 2.8-.1.1a1.7 1.7 0 0 0-.3 1.9l.1.2v3.2l-.2.1a1.7 1.7 0 0 0-1 1.5 1.7 1.7 0 0 0 1 1.5l.2.1v3.2Z',
    eye: 'M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z',
    eyeOff:
      'm3 3 18 18M10.6 6.2A10 10 0 0 1 12 6c6.1 0 9.5 6 9.5 6a16 16 0 0 1-3.2 3.8M6.2 6.7C3.8 8.1 2.5 12 2.5 12s3.4 6 9.5 6c1 0 1.9-.2 2.7-.5',
    close: 'm6 6 12 12M18 6 6 18',
    chevronLeft: 'm15 18-6-6 6-6',
    chevronRight: 'm9 18 6-6-6-6',
  };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {name === 'history' ? (
        <>
          <Circle cx="12" cy="12" r="9" stroke={color} strokeWidth="1.8" />
          <Path
            d={paths.history}
            stroke={color}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : name === 'eye' || name === 'eyeOff' || name === 'close' ? (
        <>
          <Path
            d={paths[name]}
            stroke={color}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {name === 'eye' ? (
            <Circle cx="12" cy="12" r="2.5" stroke={color} strokeWidth="1.8" />
          ) : null}
        </>
      ) : (
        <Path
          d={paths[name]}
          stroke={color}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </Svg>
  );
}

function ActionButton({
  label,
  disabled,
  onPress,
  secondary = false,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondaryButton,
        disabled && styles.disabledButton,
        pressed && !disabled && styles.pressedButton,
      ]}
    >
      <Text
        style={[styles.buttonText, secondary && styles.secondaryButtonText]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const colors = {
  background: '#F3F6F5',
  ink: '#172521',
  muted: '#66736E',
  accent: '#146B56',
  border: '#E2E9E5',
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 36,
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 12,
    marginBottom: 12,
  },
  tabBar: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    flexDirection: 'row',
    marginHorizontal: 14,
    marginBottom: 4,
    padding: 5,
  },
  tabButton: {
    alignItems: 'center',
    backgroundColor: 'transparent',
    borderRadius: 11,
    flex: 1,
    gap: 3,
    justifyContent: 'center',
    minHeight: 54,
    paddingHorizontal: 2,
  },
  selectedTabButton: {
    backgroundColor: '#E8F3EE',
  },
  tabButtonText: {
    color: colors.muted,
    fontSize: 10,
    fontWeight: '600',
  },
  selectedTabButtonText: {
    color: colors.accent,
    fontWeight: '700',
  },
  pages: {
    flex: 1,
  },
  eyebrow: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  title: {
    color: colors.ink,
    fontSize: 30,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.muted,
    fontSize: 15,
    lineHeight: 22,
    marginTop: 6,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    padding: 18,
  },
  cardTitle: {
    color: colors.ink,
    fontSize: 17,
    fontWeight: '700',
  },
  metricsCard: {
    backgroundColor: '#FFFFFF',
    borderColor: colors.border,
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 20,
    padding: 18,
  },
  metricsHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  eyeButton: {
    alignItems: 'center',
    backgroundColor: '#E8F3EE',
    borderRadius: 22,
    height: 42,
    justifyContent: 'center',
    width: 42,
  },
  dailyEarningsValue: {
    color: colors.ink,
    fontSize: 32,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    marginTop: 14,
  },
  metricDivider: {
    backgroundColor: colors.border,
    height: 1,
    marginVertical: 16,
  },
  metricGrid: {
    flexDirection: 'row',
    gap: 14,
  },
  metricItem: {
    flex: 1,
    minWidth: 0,
  },
  metricLabel: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  metricValue: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 5,
  },
  goalProgressTrack: {
    backgroundColor: '#E8EEEB',
    borderRadius: 4,
    height: 7,
    marginTop: 16,
    overflow: 'hidden',
  },
  goalProgressValue: {
    backgroundColor: colors.accent,
    borderRadius: 4,
    height: '100%',
  },
  linkText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  odometerStatusPill: {
    backgroundColor: '#EEF0EF',
    borderRadius: 12,
    marginLeft: 'auto',
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  odometerStatusPillActive: {
    backgroundColor: '#E4F3EA',
  },
  odometerStatusText: {
    color: colors.muted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  odometerStatusTextActive: {
    color: colors.accent,
  },
  tripMetrics: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
    gap: 15,
    marginTop: 18,
    paddingTop: 16,
  },
  tripMetric: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 4,
  },
  tripMetricValue: {
    color: colors.ink,
    fontSize: 15,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
  },
  odometerDistance: {
    color: colors.accent,
    fontSize: 36,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    marginTop: 10,
  },
  rateInputRow: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: '#F3F6F5',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    marginTop: 14,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  ratePrefix: {
    color: colors.muted,
    fontSize: 16,
    fontWeight: '600',
  },
  rateInput: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    minWidth: 90,
    paddingHorizontal: 8,
    paddingVertical: 8,
    textAlign: 'right',
  },
  rateSuffix: {
    color: colors.muted,
    fontSize: 14,
  },
  vehicleCostFields: {
    gap: 12,
    marginTop: 14,
  },
  vehicleCostField: {
    gap: 6,
  },
  vehicleCostInputRow: {
    alignItems: 'center',
    backgroundColor: '#F3F6F5',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 46,
    paddingHorizontal: 12,
  },
  vehicleCostInput: {
    color: colors.ink,
    flex: 1,
    fontSize: 16,
    fontVariant: ['tabular-nums'],
    minWidth: 0,
    paddingHorizontal: 8,
    paddingVertical: 8,
    textAlign: 'right',
  },
  assistantToggleRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 12,
  },
  assistantToggleContent: {
    flex: 1,
    gap: 3,
  },
  assistantToggleTitle: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
  },
  assistantToggleDivider: {
    borderTopColor: colors.border,
    borderTopWidth: 1,
  },
  assistantPreview: {
    alignItems: 'center',
    backgroundColor: '#F3F6F4',
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
    marginTop: 6,
    padding: 10,
  },
  assistantPreviewTraffic: {
    alignItems: 'center',
    backgroundColor: '#202925',
    borderRadius: 10,
    gap: 4,
    padding: 5,
  },
  assistantPreviewLight: {
    backgroundColor: '#424A46',
    borderRadius: 6,
    height: 11,
    width: 11,
  },
  assistantPreviewLightActive: {
    backgroundColor: '#2E7D32',
  },
  assistantPreviewContent: {
    flex: 1,
    gap: 2,
  },
  assistantPreviewEyebrow: {
    color: colors.muted,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  assistantPreviewFare: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  assistantPreviewNet: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  presetInputRow: {
    alignItems: 'center',
    backgroundColor: '#F3F6F5',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    marginTop: 14,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  presetInput: {
    color: colors.ink,
    flex: 1,
    fontSize: 16,
    minWidth: 0,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  presetAddButton: {
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: 8,
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: 12,
  },
  presetAddButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  pixConfigFields: {
    gap: 10,
    marginTop: 14,
  },
  pixConfigInput: {
    backgroundColor: '#F3F6F5',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 15,
    minHeight: 46,
    paddingHorizontal: 12,
  },
  presetList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 14,
  },
  presetChip: {
    alignItems: 'center',
    backgroundColor: '#EDF3F0',
    borderRadius: 18,
    flexDirection: 'row',
    minHeight: 38,
    paddingLeft: 12,
    paddingRight: 4,
  },
  presetChipText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '600',
  },
  presetRemoveButton: {
    alignItems: 'center',
    height: 30,
    justifyContent: 'center',
    marginLeft: 5,
    width: 30,
  },
  calendarOverlay: {
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  calendarCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
  },
  calendarTitle: {
    color: colors.ink,
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
  },
  calendarMonthHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  calendarArrow: {
    alignItems: 'center',
    backgroundColor: '#F3F6F5',
    borderRadius: 20,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  calendarMonth: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
    textTransform: 'capitalize',
  },
  calendarGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  calendarCell: {
    alignItems: 'center',
    height: 42,
    justifyContent: 'center',
    width: '14.2857%',
  },
  calendarWeekday: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  calendarDay: {
    borderRadius: 21,
  },
  selectedCalendarDay: {
    backgroundColor: colors.accent,
  },
  calendarDayText: {
    color: colors.ink,
    fontSize: 14,
  },
  selectedCalendarDayText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  paymentFilters: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
    marginTop: 16,
  },
  paymentDateInput: {
    alignItems: 'flex-start',
    backgroundColor: '#FFFFFF',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minWidth: 0,
    minHeight: 46,
    paddingHorizontal: 10,
  },
  paymentDateLabel: {
    color: colors.muted,
    fontSize: 11,
  },
  paymentDateValue: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 2,
  },
  paymentTotal: {
    alignItems: 'center',
    backgroundColor: '#E8F3EE',
    borderRadius: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  paymentTotalLabel: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
  },
  paymentTotalValue: {
    color: colors.accent,
    fontSize: 19,
    fontWeight: '700',
  },
  paymentHistoryRow: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
    padding: 16,
  },
  paymentHistoryCopy: {
    flex: 1,
    minWidth: 0,
  },
  paymentHistoryTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  paymentHistoryAmount: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
  },
  paymentDeleteButton: {
    alignItems: 'center',
    backgroundColor: '#FCEFED',
    borderRadius: 8,
    justifyContent: 'center',
    minHeight: 34,
    paddingHorizontal: 9,
  },
  paymentDeleteText: {
    color: '#A63D35',
    fontSize: 12,
    fontWeight: '700',
  },
  paymentModalRoot: {
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
    flex: 1,
    justifyContent: 'center',
  },
  paymentModalScroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 24,
  },
  paymentModalCard: {
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 18,
  },
  paymentModalStatus: {
    color: colors.accent,
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
    textAlign: 'center',
  },
  paymentQrImage: {
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
  },
  paymentQrPlaceholder: {
    alignItems: 'center',
    alignSelf: 'center',
    backgroundColor: '#F3F6F5',
    justifyContent: 'center',
    padding: 20,
  },
  paymentModalMessage: {
    color: colors.muted,
    fontSize: 14,
    textAlign: 'center',
  },
  paymentModalError: {
    color: '#A63D35',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
    textAlign: 'center',
  },
  paymentInformButton: {
    alignSelf: 'center',
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  paymentInformText: {
    color: colors.accent,
    fontSize: 15,
    textDecorationLine: 'underline',
  },
  paymentEntryPanel: {
    marginBottom: 4,
  },
  paymentAmountRow: {
    alignItems: 'center',
    backgroundColor: '#F3F6F5',
    borderColor: colors.border,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 52,
    paddingHorizontal: 12,
  },
  paymentAmountPrefix: {
    color: colors.muted,
    fontSize: 17,
    fontWeight: '700',
  },
  paymentAmountInput: {
    color: colors.ink,
    flex: 1,
    fontSize: 20,
    fontWeight: '700',
    minWidth: 0,
    paddingHorizontal: 10,
  },
  paymentAmountClear: {
    alignItems: 'center',
    backgroundColor: '#E8EEEB',
    borderRadius: 8,
    height: 38,
    justifyContent: 'center',
    width: 38,
  },
  paymentPresetRow: {
    gap: 8,
    paddingVertical: 10,
  },
  paymentPresetButton: {
    alignItems: 'center',
    backgroundColor: '#EDF3F0',
    borderRadius: 9,
    justifyContent: 'center',
    minHeight: 42,
    paddingHorizontal: 12,
  },
  paymentPresetButtonText: {
    color: colors.accent,
    fontSize: 14,
    fontWeight: '700',
  },
  body: {
    color: colors.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 9,
  },
  statusRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 9,
  },
  statusDot: {
    borderRadius: 6,
    height: 10,
    width: 10,
  },
  statusDotActive: {
    backgroundColor: '#16845F',
  },
  statusDotInactive: {
    backgroundColor: '#D69A37',
  },
  movementStoppedDot: {
    backgroundColor: '#66736E',
  },
  button: {
    alignItems: 'center',
    backgroundColor: colors.accent,
    borderRadius: 10,
    marginTop: 16,
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  secondaryButton: {
    backgroundColor: '#EDF3F0',
    borderColor: colors.border,
    borderWidth: 1,
  },
  disabledButton: {
    opacity: 0.55,
  },
  pressedButton: {
    opacity: 0.82,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  secondaryButtonText: {
    color: colors.ink,
  },
  privacyNote: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 14,
  },
  streamStatus: {
    alignItems: 'flex-start',
    backgroundColor: '#FFFFFF',
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
    padding: 14,
  },
  streamStatusCopy: {
    flex: 1,
  },
  streamStatusTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  sectionHeader: {
    alignItems: 'baseline',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
    marginTop: 4,
  },
  sectionTitle: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: '700',
  },
  mutedText: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  errorCard: {
    borderColor: '#F1C7C3',
  },
  errorText: {
    color: '#A63D35',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 8,
  },
});

export default App;
