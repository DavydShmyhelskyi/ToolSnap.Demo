import 'dart:js_interop';

/// Зв'язок з оболонкою демо (`site/bridge.js`): вона тримає спільний стан, показує
/// «сповіщення» телефона й каже, хто зараз тримає його в руках.
@JS('toolsnapDemo')
external DemoBridge get demoBridge;

extension type DemoBridge(JSObject _) implements JSObject {
  /// Збережена сесія у форматі, який записує `AuthRepository`.
  external String get user;
  external String get token;
  external String get refresh;
  external String get photosUrl;

  /// Сторінку відкрили автоматичні перевірки.
  external bool get checks;

  /// Які знімки може «зробити» камера: `[{"file", "label"}]`.
  external String get shots;

  /// Інструменти з наліпками: `[{"code", "label"}]`.
  external String get stickers;
  external double get latitude;
  external double get longitude;
  external void notify(String title, String body, String route);
  external set onPush(JSFunction handler);
  external set onOpen(JSFunction handler);
  external void ready();
}
