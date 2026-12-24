/// Помилка SQLite, яку ловлять репозиторії застосунку. У демо не виникає.
class SqliteException implements Exception {
  const SqliteException(this.resultCode);

  final int resultCode;
}
