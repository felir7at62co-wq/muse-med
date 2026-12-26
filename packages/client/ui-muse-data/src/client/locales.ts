/** Labels for the workspace tab and read-only connector history. */
export const en = {
  workspaceTab: 'Manage workspace',
  workspaceTabDescription: 'View the current workspace or add a folder.',
  addWorkspace: 'Add workspace',
  workspaceUnavailable: 'Unable to open the workspace.',
  connectorRow: 'Connector token',
}
/** Simplified Chinese labels for the workspace tab and read-only connector history. */
export const zh = {
  workspaceTab: '管理工作区',
  workspaceTabDescription: '查看当前目录或添加文件夹',
  addWorkspace: '添加工作区',
  workspaceUnavailable: '暂时无法打开工作区',
  connectorRow: '连接器令牌',
}
/** Japanese labels for the workspace tab and read-only connector history. */
export const ja = {
  workspaceTab: 'ワークスペースを管理',
  workspaceTabDescription: '現在のワークスペースを確認するか、フォルダを追加します。',
  addWorkspace: 'ワークスペースを追加',
  workspaceUnavailable: 'ワークスペースを開けません。',
  connectorRow: 'コネクタトークン',
}
/** Spanish labels for the workspace tab and read-only connector history. */
export const es = {
  workspaceTab: 'Gestionar espacio de trabajo',
  workspaceTabDescription: 'Consulta el espacio actual o añade una carpeta.',
  addWorkspace: 'Añadir espacio',
  workspaceUnavailable: 'No se pudo abrir el espacio de trabajo.',
  connectorRow: 'Token de conector',
}
/** French labels for the workspace tab and read-only connector history. */
export const fr = {
  workspaceTab: 'Gérer l’espace de travail',
  workspaceTabDescription: 'Consultez l’espace actuel ou ajoutez un dossier.',
  addWorkspace: 'Ajouter un espace',
  workspaceUnavailable: 'Impossible d’ouvrir l’espace de travail.',
  connectorRow: 'Jeton de connecteur',
}
/** German labels for the workspace tab and read-only connector history. */
export const de = {
  workspaceTab: 'Arbeitsbereich verwalten',
  workspaceTabDescription: 'Aktuellen Arbeitsbereich anzeigen oder einen Ordner hinzufügen.',
  addWorkspace: 'Arbeitsbereich hinzufügen',
  workspaceUnavailable: 'Der Arbeitsbereich konnte nicht geöffnet werden.',
  connectorRow: 'Connector-Token',
}
/** Russian labels for the workspace tab and read-only connector history. */
export const ru = {
  workspaceTab: 'Управление рабочей областью',
  workspaceTabDescription: 'Просмотреть текущую рабочую область или добавить папку.',
  addWorkspace: 'Добавить рабочую область',
  workspaceUnavailable: 'Не удалось открыть рабочую область.',
  connectorRow: 'Токен коннектора',
}
/** Portuguese labels for the workspace tab and read-only connector history. */
export const pt = {
  workspaceTab: 'Gerenciar espaço de trabalho',
  workspaceTabDescription: 'Veja o espaço atual ou adicione uma pasta.',
  addWorkspace: 'Adicionar espaço',
  workspaceUnavailable: 'Não foi possível abrir o espaço de trabalho.',
  connectorRow: 'Token de conector',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Workspace and private history labels. */
    museData: keyof typeof en
  }
}
