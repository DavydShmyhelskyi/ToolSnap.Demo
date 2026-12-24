import 'package:flutter/rendering.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'config/app_config.dart';
import 'config/strings.dart';
import 'data/local/local_database.dart';
import 'data/repositories/auth_repository.dart';
import 'data/services/api_client.dart';
import 'data/services/geocoding_service.dart';
import 'data/services/token_storage.dart';
import 'demo/demo_bridge.dart';
import 'demo/demo_services.dart';
import 'main.dart';
import 'routing/routes.dart';
import 'ui/map/map_screen.dart';

/// Застосунок ToolSnap у браузері. Екрани, моделі, черга дій і синхронізація — справжні;
/// замінено лише те, чого у браузері немає: камеру, геолокацію, push, базу на диску.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SharedPreferences.setMockInitialValues({'current_user': demoBridge.user});
  FlutterSecureStorage.setMockInitialValues({
    'access_token': demoBridge.token,
    'refresh_token': demoBridge.refresh,
  });
  final prefs = await SharedPreferences.getInstance();
  S.use('uk');
  const tokens = TokenStorage();
  final api = ApiClient(baseUrl: AppConfig.apiBaseUrl, tokens: tokens);
  final auth = AuthRepository(
    api: api,
    tokens: tokens,
    prefs: prefs,
    biometrics: DemoBiometrics(),
    lock: const DemoLock(),
  );
  await auth.restore();
  await auth.unlockWithPin('1234');
  runApp(
    MultiProvider(
      providers: buildProviders(
        api: api,
        auth: auth,
        prefs: prefs,
        geolocation: DemoGeolocation(),
        photoPicker: DemoCamera(),
        notifications: DemoNotifications(),
        push: DemoPush(defaultRoute: Routes.myTools),
        mapTiles: MapTileSource.openStreetMap,
        geocoding: GeocodingService(),
        appIcons: DemoAppIcons(),
        database: await LocalDatabase.openForApp(),
        connectivity: DemoConnectivity(),
      ),
      child: const ToolSnapApp(),
    ),
  );
  // Дерево доступності перебудовується на кожен кадр прокручування, тому зазвичай його немає:
  // читач екрана вмикає його сам, а автоматичні перевірки — адресою з `?checks`.
  if (demoBridge.checks) SemanticsBinding.instance.ensureSemantics();
  demoBridge.ready();
}
