import 'dart:convert';
import 'dart:typed_data';

import '../sync/pending_action.dart';

/// База телефона для демо: ті самі методи, що в застосунку, але все в пам'яті.
/// Справжня (`lib/data/local/local_database.dart` у ToolSnap.Flutter) — зашифрований SQLite.
class LocalDatabase {
  LocalDatabase._();

  factory LocalDatabase.inMemory() => LocalDatabase._();

  static Future<LocalDatabase> openForApp() async => LocalDatabase._();

  static Future<void> startOver() async {}

  Map<String, Map<String, Map<String, Object?>>> _records = {};
  Map<String, String> _meta = {};
  Map<String, String> _outbox = {};
  Map<String, List<ActionFile>> _files = {};
  Map<String, (Uint8List?, int)> _photos = {};
  Map<String, Map<String, String>> _drafts = {};

  final Map<String, List<Map<String, Object?>>> _lists = {};
  final Map<String, List<PendingAction>> _actions = {};

  void close() {}

  bool _inTransaction = false;

  T transaction<T>(T Function() body) {
    if (_inTransaction) return body();
    final before = (
      {for (final e in _records.entries) e.key: {...e.value}},
      {..._meta},
      {..._outbox},
      {..._files},
      {..._photos},
      {for (final e in _drafts.entries) e.key: {...e.value}},
    );
    _inTransaction = true;
    try {
      return body();
    } on Object {
      final (records, meta, outbox, files, photos, drafts) = before;
      _records = records;
      _meta = meta;
      _outbox = outbox;
      _files = files;
      _photos = photos;
      _drafts = drafts;
      _lists.clear();
      _actions.clear();
      rethrow;
    } finally {
      _inTransaction = false;
    }
  }

  List<Map<String, Object?>> records(String section) => _lists[section] ??=
      List.unmodifiable(_records[section]?.values ?? const []);

  void putRecord(String section, Map<String, Object?> record) {
    _lists.remove(section);
    (_records[section] ??= {})[record['id']! as String] =
        jsonDecode(jsonEncode(record)) as Map<String, Object?>;
  }

  void deleteRecord(String section, String id) {
    _lists.remove(section);
    _records[section]?.remove(id);
  }

  void clearRecords() {
    _lists.clear();
    _records = {};
  }

  String? meta(String key) => _meta[key];

  void setMeta(String key, String? value) {
    if (value == null) {
      _meta.remove(key);
    } else {
      _meta[key] = value;
    }
  }

  List<PendingAction> actions(String userId) =>
      _actions[userId] ??= List.unmodifiable([
        for (final json in _outbox.values)
          if (PendingAction.fromJson(jsonDecode(json) as Map<String, Object?>)
              case final action when action.userId == userId)
            action,
      ]);

  void addAction(PendingAction action, [List<ActionFile> files = const []]) {
    _actions.remove(action.userId);
    _outbox[action.id] = jsonEncode(action.toJson());
    _files[action.id] = [...files];
  }

  void updateAction(PendingAction action) {
    _actions.remove(action.userId);
    if (_outbox.containsKey(action.id)) {
      _outbox[action.id] = jsonEncode(action.toJson());
    }
  }

  void removeAction(String id) {
    _actions.clear();
    _outbox.remove(id);
    _files.remove(id);
  }

  List<ActionFile> actionFiles(String actionId) => [...?_files[actionId]];

  int actionBytes(String actionId) =>
      (_files[actionId] ?? const []).fold(0, (sum, f) => sum + f.bytes.length);

  List<Map<String, Object?>> editDrafts(String userId) => [
    for (final json in _drafts[userId]?.values ?? const <String>[])
      jsonDecode(json) as Map<String, Object?>,
  ];

  int editDraftCount(String userId) => _drafts[userId]?.length ?? 0;

  void putEditDraft(String userId, Map<String, Object?> draft) =>
      (_drafts[userId] ??= {})[draft['id']! as String] = jsonEncode(draft);

  void deleteEditDraft(String userId, String id) => _drafts[userId]?.remove(id);

  (bool, Uint8List?) photo(String key) =>
      _photos.containsKey(key) ? (true, _photos[key]!.$1) : (false, null);

  void putPhoto(String key, Uint8List? bytes) =>
      _photos[key] = (bytes, DateTime.now().millisecondsSinceEpoch);

  void deletePhoto(String key) => _photos.remove(key);

  DateTime? photoSavedAt(String key) => switch (_photos[key]) {
    (_, final at) => DateTime.fromMillisecondsSinceEpoch(at),
    null => null,
  };

  static const cacheLimit = 60 * 1024 * 1024;

  void cachePhoto(String key, Uint8List? bytes, {int limit = cacheLimit}) =>
      putPhoto(key, bytes);

  void compact({int threshold = 20 * 1024 * 1024}) {}

  void clearCache() {
    clearRecords();
    _photos = {};
    _meta = {};
  }

  void wipe(String userId) {
    clearCache();
    for (final action in actions(userId)) {
      _outbox.remove(action.id);
      _files.remove(action.id);
    }
    _actions.clear();
    _drafts.remove(userId);
  }
}
