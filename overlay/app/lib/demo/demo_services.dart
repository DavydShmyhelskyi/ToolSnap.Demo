import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';

import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';

import '../data/models/detection_models.dart';
import '../data/services/app_icon_service.dart';
import '../data/services/app_lock_service.dart';
import '../data/services/biometric_service.dart';
import '../data/services/connectivity_service.dart';
import '../data/services/device_services.dart';
import '../data/services/notification_service.dart';
import '../data/services/photo_quality.dart';
import '../data/services/push_service.dart';
import 'demo_bridge.dart';

String _t(String uk, String en) => _english ? en : uk;
bool get _english => WidgetsBinding.instance.platformDispatcher.locale.languageCode == 'en';

/// Працівник завжди стоїть на головному складі демокомпанії.
class DemoGeolocation extends GeolocationService {
  @override
  Future<LocationReading> current() async => LocationReading.ok(
    demoBridge.latitude,
    demoBridge.longitude,
    accuracy: 8,
  );
}

/// Палець «прикладено» завжди.
class DemoBiometrics extends BiometricService {
  @override
  Future<bool> isAvailable() async => true;

  @override
  Future<bool> authenticate(String reason) async => true;
}

/// PIN у пам'яті, без довгого обчислення ключа: перший вхід — 1234.
class DemoLock extends AppLockService {
  const DemoLock();

  static String? _pin = '1234';
  static bool _biometric = false;
  static int _failed = 0;

  @override
  Future<bool> hasPin() async => _pin != null;

  @override
  Future<void> setPin(String pin) async {
    _pin = pin;
    _failed = 0;
  }

  @override
  Future<int> attemptsLeft() async => AppLockService.maxAttempts - _failed;

  @override
  Future<PinCheck> verify(String pin) async {
    if (pin == _pin) {
      _failed = 0;
      return PinCheck.correct;
    }
    return ++_failed >= AppLockService.maxAttempts
        ? PinCheck.locked
        : PinCheck.wrong;
  }

  @override
  Future<bool> biometricEnabled() async => _biometric;

  @override
  Future<void> setBiometricEnabled(bool enabled) async => _biometric = enabled;

  @override
  Future<void> clear() async {
    _pin = null;
    _biometric = false;
    _failed = 0;
  }
}

class DemoConnectivity extends ConnectivityService {
  @override
  Stream<void> get restored => const Stream.empty();
}

/// «Push» надсилає підроблений сервер, коли в панелі чи на іншому телефоні щось змінилося.
class DemoPush extends PushService {
  DemoPush({required super.defaultRoute});

  @override
  bool get ready => true;

  @override
  Future<void> init({
    required void Function(PushMessage message) onForeground,
    required void Function(String route) onOpen,
  }) async {
    demoBridge.onPush = ((String title, String body, String route) {
      onForeground(
        PushMessage(
          title: title,
          body: body,
          route: route.isEmpty ? defaultRoute : route,
        ),
      );
    }).toJS;
    demoBridge.onOpen = ((String route) => onOpen(route)).toJS;
  }

  @override
  Stream<String> get registrations => const Stream.empty();

  @override
  Future<void> register() async {}
}

/// Сповіщення показує оболонка демо вгорі телефона.
class DemoNotifications extends NotificationService {
  @override
  Future<void> init() async {}

  @override
  Future<void> requestPermission() async {}

  @override
  Future<void> scheduleSessionReminder(
    DateTime at, {
    required String title,
    required String body,
  }) async {}

  @override
  Future<void> dropReminder(String assignmentId) async {}

  @override
  Future<void> syncDeadlineReminders(
    List<DeadlineReminder> reminders, {
    required String route,
    required String title,
    required String Function(DeadlineReminder) body,
    Duration before = NotificationService.remindBefore,
  }) async {}

  @override
  Future<void> show({
    required String title,
    required String body,
    required String route,
  }) async {
    // Порожній push лише просить застосунок синхронізуватися.
    if (title.isNotEmpty) demoBridge.notify(title, body, route);
  }

  @override
  Future<void> clear() async {}
}

/// Піктограму на робочому столі браузер не змінить, але вибір працює.
class DemoAppIcons implements AppIconService {
  AppIconVariant _current = AppIconVariant.main;

  @override
  bool get isSupported => true;

  @override
  Future<AppIconVariant> current() async => _current;

  @override
  Future<void> select(AppIconVariant variant) async => _current = variant;
}

/// Замість камери — вибір готового знімка; наліпку «сканують» зі списку.
class DemoCamera extends PhotoPickerService {
  static List<Map<String, Object?>> _list(String json) =>
      (jsonDecode(json) as List<Object?>).cast();

  BuildContext? get _context {
    BuildContext? found;
    void visit(Element element) {
      if (element is StatefulElement && element.state is NavigatorState) {
        found = element;
      }
      element.visitChildren(visit);
    }

    WidgetsBinding.instance.rootElement?.visitChildren(visit);
    return found;
  }

  Future<PickedPhoto?> _shoot(BuildContext context, String label) async {
    final file = await Navigator.of(context, rootNavigator: true).push<String>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => _DemoCameraScreen(label: label),
      ),
    );
    if (file == null) return null;
    final response = await http.get(Uri.parse('${demoBridge.photosUrl}$file'));
    return PickedPhoto(name: file, bytes: response.bodyBytes);
  }

  @override
  Future<PickedPhoto?> fromCamera() async {
    final context = _context;
    return context == null ? null : _shoot(_inner(context), '');
  }

  @override
  Future<List<PickedPhoto>> lost() async => const [];

  @override
  Future<PickedPhoto?> withOutline(
    BuildContext context,
    String outline,
    String label, {
    bool vehicle = false,
  }) => _shoot(context, label);

  @override
  Future<String?> scanQr(BuildContext context) =>
      Navigator.of(context, rootNavigator: true).push<String>(
        MaterialPageRoute(
          fullscreenDialog: true,
          builder: (_) => const _DemoQrScreen(),
        ),
      );

  @override
  Future<PhotoProblem?> problem(PickedPhoto photo) async => null;

  @override
  Future<List<PickedPhoto>> fromGallery() async {
    final photo = await fromCamera();
    return [?photo];
  }

  @override
  Future<PickedPhoto?> document() async => fromCamera();

  @override
  Future<void> sweep() async {}

  /// Контекст під навігатором: `Navigator.of` шукає вгору від нього.
  static BuildContext _inner(BuildContext navigator) {
    BuildContext? child;
    (navigator as Element).visitChildren((e) => child ??= e);
    return child ?? navigator;
  }
}

class _DemoCameraScreen extends StatefulWidget {
  const _DemoCameraScreen({required this.label});

  final String label;

  @override
  State<_DemoCameraScreen> createState() => _DemoCameraScreenState();
}

class _DemoCameraScreenState extends State<_DemoCameraScreen> {
  late final _shots = DemoCamera._list(demoBridge.shots);
  int _selected = 0;

  @override
  Widget build(BuildContext context) {
    final shot = _shots[_selected];
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(
          widget.label.isEmpty ? _t('Камера', 'Camera') : widget.label,
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: Image.network(
                '${demoBridge.photosUrl}${shot['file']}',
                fit: BoxFit.contain,
                semanticLabel: shot['label'] as String?,
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                _t(
                  'Демонстрація: оберіть, що «бачить» камера',
                  'Demo: choose what the camera "sees"',
                ),
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white),
              ),
            ),
            // Усі знімки на виду: прокрутку вбік легко не помітити.
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Wrap(
                spacing: 4,
                runSpacing: 4,
                alignment: WrapAlignment.center,
                children: [
                  for (final (i, option) in _shots.indexed)
                    Semantics(
                      button: true,
                      selected: i == _selected,
                      label: option['label'] as String?,
                      child: GestureDetector(
                        onTap: () => setState(() => _selected = i),
                        child: Container(
                          width: 46,
                          height: 46,
                          decoration: BoxDecoration(
                            border: Border.all(
                              color: i == _selected
                                  ? Colors.amber
                                  : Colors.white24,
                              width: 3,
                            ),
                          ),
                          child: Image.network(
                            '${demoBridge.photosUrl}${option['file']}',
                            fit: BoxFit.cover,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: FilledButton.icon(
                onPressed: () {
                  unawaited(HapticFeedback.selectionClick());
                  Navigator.of(context).pop(shot['file'] as String);
                },
                icon: const Icon(Icons.camera_alt),
                label: Text(_t('Зняти', 'Shoot')),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DemoQrScreen extends StatelessWidget {
  const _DemoQrScreen();

  @override
  Widget build(BuildContext context) {
    final stickers = DemoCamera._list(demoBridge.stickers);
    return Scaffold(
      appBar: AppBar(title: Text(_t('Наведіть на наліпку', 'Scan a sticker'))),
      body: ListView(
        children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text(
              _t(
                'Демонстрація: оберіть інструмент, наліпку якого «сканує» камера.',
                'Demo: choose the tool whose sticker the camera "scans".',
              ),
            ),
          ),
          for (final sticker in stickers)
            ListTile(
              leading: const Icon(Icons.qr_code_2),
              title: Text(sticker['label']! as String),
              onTap: () => Navigator.of(context).pop(sticker['code']),
            ),
        ],
      ),
    );
  }
}
