import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import { connectionRpc } from "../shared/control";
import {
  DEFAULT_TOKEN_ENV,
  TOKEN_ENV_NAME,
  telegramSettings,
  type TelegramSettings,
} from "../shared/settings";

type Fields = Omit<TelegramSettings, "allowedUserIds" | "allowedChatIds" | "maxAttachmentBytes"> & {
  allowedUserIds: string;
  allowedChatIds: string;
  maxAttachmentBytes: string;
};

type Draft = { revision: string; fields: Fields };
type Colors = PluginSurfaceProps["theme"]["colors"];

function fieldsFrom(values: TelegramSettings): Fields {
  return {
    ...values,
    allowedUserIds: values.allowedUserIds.join(", "),
    allowedChatIds: values.allowedChatIds.join(", "),
    maxAttachmentBytes: String(values.maxAttachmentBytes),
  };
}

function parseFields(fields: Fields) {
  const bytes = fields.maxAttachmentBytes.trim();
  return telegramSettings.schema.safeParse({
    ...fields,
    allowedUserIds: fields.allowedUserIds.split(/[\s,]+/).filter(Boolean),
    allowedChatIds: fields.allowedChatIds.split(/[\s,]+/).filter(Boolean),
    defaultProvider: fields.defaultProvider.trim(),
    stateDirectory: fields.stateDirectory.trim(),
    maxAttachmentBytes: /^[0-9]+$/.test(bytes) ? Number(bytes) : Number.NaN,
  });
}

function SettingsField({
  colors, label, hint, error, value, onChangeText, disabled, placeholder, numeric,
}: {
  colors: Colors;
  label: string;
  hint?: string;
  error?: string;
  value: string;
  onChangeText: (value: string) => void;
  disabled: boolean;
  placeholder?: string;
  numeric?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
      {hint && <Text style={[styles.note, { color: colors.foregroundMuted }]}>{hint}</Text>}
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={error ?? hint}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        editable={!disabled}
        keyboardType={numeric ? "number-pad" : "default"}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        style={[
          styles.input,
          {
            color: colors.foreground,
            backgroundColor: colors.surface2,
            borderColor: error ? colors.statusDanger : colors.border,
          },
        ]}
        value={value}
        onChangeText={onChangeText}
      />
      {error && (
        <Text accessibilityRole="alert" style={[styles.note, { color: colors.statusDanger }]}>
          {error}
        </Text>
      )}
    </View>
  );
}

export function TelegramSettingsScreen(props: PluginSurfaceProps) {
  return <TelegramSettingsEditor key={props.host.id} {...props} />;
}

function TelegramSettingsEditor({ theme: { colors }, layout, host }: PluginSurfaceProps) {
  const settings = useSettings(telegramSettings);
  const requestConnection = useRpc(connectionRpc);
  const connection = useMutation({ mutationFn: (_revision: string) => requestConnection({}) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [tokenError, setTokenError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reloading, setReloading] = useState(false);
  const actionInProgress = useRef(false);

  const current = settings.status === "ready" ? settings : null;
  const fields = draft?.fields ?? (current && fieldsFrom(current.values));
  const stale = !!draft && !!current && draft.revision !== current.revision;
  const disabled = settings.saving || connection.isPending || reloading;
  const validation = showValidation && fields ? parseFields(fields) : null;
  const issues = validation?.success === false ? validation.error.issues : [];
  const connectionIsCurrent = !!current && connection.variables === current.revision;

  function changeField<Key extends keyof Fields>(key: Key, value: Fields[Key]) {
    if (disabled || actionInProgress.current) return;
    setSaved(false);
    setDraft((previous) => {
      const base = previous ?? (current && { revision: current.revision, fields: fieldsFrom(current.values) });
      return base && { ...base, fields: { ...base.fields, [key]: value } };
    });
  }

  async function save() {
    if (!draft || !current || stale || tokenError || disabled || actionInProgress.current) return;
    setShowValidation(true);
    const result = parseFields(draft.fields);
    if (!result.success) return;

    actionInProgress.current = true;
    try {
      if (await settings.save(result.data, draft.revision)) {
        setDraft(null);
        setShowValidation(false);
        setSaved(true);
      }
    } finally {
      actionInProgress.current = false;
    }
  }

  async function reload(discard = false) {
    if (disabled || actionInProgress.current) return;
    actionInProgress.current = true;
    setReloading(true);
    setSaved(false);
    if (discard) {
      setDraft(null);
      setShowValidation(false);
      setTokenError(false);
    }
    try {
      await settings.reload();
    } finally {
      actionInProgress.current = false;
      setReloading(false);
    }
  }

  const note = [styles.note, { color: colors.foregroundMuted }];
  const errorText = [styles.note, { color: colors.statusDanger }];
  const fieldProps = { colors, disabled };
  const issueFor = (key: keyof Fields) => issues.find((issue) => issue.path[0] === key)?.message;

  return (
    <View style={{ gap: layout.compact ? 16 : 24 }}>
      {settings.status === "loading" && (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
          <Text accessibilityLiveRegion="polite" style={note}>Loading Telegram settings…</Text>
        </View>
      )}
      {(settings.status === "error" || settings.status === "invalid") && (
        <SettingsSection title="Settings unavailable">
          <Text accessibilityRole="alert" style={errorText}>
            {settings.status === "invalid"
              ? "The settings saved on this host could not be read as Telegram settings."
              : settings.error}
          </Text>
          <SettingsCard>
            <SettingsAction
              label="Reload settings from the host"
              actionLabel={reloading ? "Reloading…" : "Retry"}
              onPress={() => void reload()}
              disabled={disabled}
            />
          </SettingsCard>
        </SettingsSection>
      )}
      {fields && (
        <>
          <SettingsSection title="Bot connection">
            <Text style={note}>
              Create a bot with @BotFather using /newbot. Set its token in the daemon’s environment on {host.label}, then enter the environment variable name below.
            </Text>
            <SettingsCard>
              <SettingsSwitch
                label="Enable Telegram bot"
                value={fields.enabled}
                onValueChange={(value) => changeField("enabled", value)}
                disabled={disabled}
              />
              <SettingsField
                {...fieldProps}
                label="Token environment variable"
                hint="Enter only the name of the environment variable. Keep the token on the daemon host."
                value={fields.tokenEnv}
                placeholder={DEFAULT_TOKEN_ENV}
                error={tokenError ? "Use letters, digits, and underscores, starting with a letter or underscore." : issueFor("tokenEnv")}
                onChangeText={(value) => {
                  const name = value.trim();
                  const valid = name === "" || TOKEN_ENV_NAME.test(name);
                  setTokenError(!valid);
                  if (valid) changeField("tokenEnv", name);
                }}
              />
              <SettingsAction
                label="Bot connection"
                hint={draft || tokenError
                  ? "Save or discard your changes before connecting."
                  : current?.values.enabled ? "Start the bot or check its current state." : "Enable and save the bot settings to connect."}
                actionLabel={connection.isPending ? "Connecting…" : connectionIsCurrent ? "Refresh connection" : "Connect"}
                onPress={() => {
                  if (current?.values.enabled && !draft && !tokenError && !disabled && !actionInProgress.current) {
                    connection.mutate(current.revision);
                  }
                }}
                disabled={disabled || !!draft || tokenError || !current?.values.enabled}
              />
            </SettingsCard>
            {connectionIsCurrent && connection.data && (
              <View style={styles.connectionStatus}>
                <Text accessibilityLiveRegion="polite" style={note}>
                  Bot status · {connection.data.state}
                </Text>
                {connection.data.error && (
                  <Text accessibilityRole="alert" style={errorText}>{connection.data.error}</Text>
                )}
              </View>
            )}
            {connectionIsCurrent && connection.isError && (
              <Text accessibilityRole="alert" style={errorText}>
                Couldn’t reach the bot on this host. Check the daemon connection and try again.
              </Text>
            )}
            <Text style={note}>
              Use one poller per bot token and remove any active webhook before connecting. After a daemon or plugin restart, open these settings and tap Connect if a new agent event hasn’t started the bot.
            </Text>
          </SettingsSection>

          <SettingsSection title="Telegram access">
            <SettingsCard>
              <SettingsField
                {...fieldProps}
                label="Allowed user IDs"
                hint="Enter numeric Telegram user IDs separated by spaces or commas. Only these users can use the bot."
                value={fields.allowedUserIds}
                placeholder="123456789"
                error={issueFor("allowedUserIds")}
                onChangeText={(value) => changeField("allowedUserIds", value)}
              />
              <SettingsSwitch
                label="Allow group chats"
                hint="A group message must come from both an allowed user and an allowed chat."
                value={fields.allowGroups}
                onValueChange={(value) => changeField("allowGroups", value)}
                disabled={disabled}
              />
              <SettingsField
                {...fieldProps}
                label="Allowed chat IDs"
                hint="Separate IDs with spaces or commas and keep the minus sign on group IDs. This list also restricts private chats when filled."
                value={fields.allowedChatIds}
                placeholder="-1001234567890"
                error={issueFor("allowedChatIds")}
                onChangeText={(value) => changeField("allowedChatIds", value)}
              />
            </SettingsCard>
            <Text style={note}>
              Telegram receives bot replies, forwarded agent output, and prompts for permission decisions. Everyone in a group can see the bot’s replies.
            </Text>
          </SettingsSection>

          <SettingsSection title="Agent and attachment defaults">
            <SettingsCard>
              <SettingsSelect
                label="Default send mode"
                hint="Queue waits for the current turn. Steer sends to the running turn and can interrupt some providers."
                value={fields.defaultSendMode}
                options={[{ label: "Queue", value: "queue" }, { label: "Steer", value: "steer" }]}
                onValueChange={(value) => changeField("defaultSendMode", value)}
                disabled={disabled}
              />
              <SettingsField
                {...fieldProps}
                label="Default provider"
                hint="Enter a provider or provider/model from /models to create agents with /new. Leave blank if you only use existing agents."
                value={fields.defaultProvider}
                onChangeText={(value) => changeField("defaultProvider", value)}
              />
              <SettingsField
                {...fieldProps}
                label="Attachment limit in bytes"
                hint="Each incoming file can be up to 20 MiB. The default is 10 MiB."
                value={fields.maxAttachmentBytes}
                numeric
                error={issueFor("maxAttachmentBytes")}
                onChangeText={(value) => changeField("maxAttachmentBytes", value)}
              />
              <SettingsField
                {...fieldProps}
                label="State directory"
                hint="Absolute path on the daemon host for saved chat bindings. Leave blank to use the plugin default."
                value={fields.stateDirectory}
                onChangeText={(value) => changeField("stateDirectory", value)}
              />
            </SettingsCard>
            <Text style={note}>Send text, images, or documents. Voice transcription is unavailable.</Text>
          </SettingsSection>

          <SettingsSection title="Save settings">
            <SettingsCard>
              <SettingsAction
                label={draft || tokenError ? "Unsaved changes" : "Telegram settings"}
                actionLabel={settings.saving ? "Saving…" : "Save"}
                onPress={() => void save()}
                disabled={disabled || !draft || !current || stale || tokenError}
              />
              {(draft || tokenError) && (
                <SettingsAction
                  label="Use the latest settings from the host"
                  actionLabel="Discard draft"
                  onPress={() => void reload(true)}
                  disabled={disabled}
                />
              )}
            </SettingsCard>
            {stale && (
              <Text accessibilityRole="alert" style={errorText}>
                The saved settings changed while you were editing. Discard your draft to load the latest version before making new edits.
              </Text>
            )}
            {issues.length > 0 && (
              <Text accessibilityRole="alert" style={errorText}>Review the fields marked above before saving.</Text>
            )}
            {settings.saveError && <Text accessibilityRole="alert" style={errorText}>{settings.saveError}</Text>}
            {saved && (
              <Text accessibilityLiveRegion="polite" style={[styles.note, { color: colors.statusSuccess }]}>
                Settings saved.
              </Text>
            )}
          </SettingsSection>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  input: { minHeight: 40, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 6, borderWidth: 1, fontSize: 14 },
  label: { fontSize: 14, fontWeight: "600" },
  note: { fontSize: 13, lineHeight: 19 },
  loading: { flexDirection: "row", alignItems: "center", gap: 8 },
  connectionStatus: { gap: 4 },
});
