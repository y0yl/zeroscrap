// spike 探针（只读）：返回客户端允许读写的工程根目录（APP_PROJECT_DIR）和编辑器版本。参数：无。
return {
  projectsPaths: await eda.sys_FileSystem.getProjectsPaths(),
  editorVersion: eda.sys_Environment.getEditorCurrentVersion(),
};
