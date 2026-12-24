import 'package:image_picker/image_picker.dart' show XFile;

/// У браузері тимчасових файлів камери немає: прибирати нічого.
abstract final class TempPhotos {
  static Future<void> discard(Iterable<XFile> files) async {}

  static Future<void> sweep() async {}
}
