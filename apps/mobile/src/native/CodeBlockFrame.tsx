import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../components/ui/AppSymbol";
import { flattenThemeColor, themeColorWithAlpha, themeColorWithContrast } from "../lib/mobileTheme";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

function codeHeaderColor(style: NativeMarkdownTextStyle, minimum: number): string {
  const background = style.codeBlockBackgroundColor;
  const muted = themeColorWithAlpha(style.codeColor, 0.6);
  return /^#[\da-f]{6}$/i.test(background)
    ? themeColorWithContrast(flattenThemeColor(muted, background), background, minimum)
    : muted;
}

/**
 * The native code block's border and header, for a fence drawn in React once it closes.
 * The block slot already applies the code block's outer margins.
 */
export function CodeBlockFrame(props: {
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const { textStyle } = props;
  return (
    <View
      style={[
        styles.block,
        {
          backgroundColor: textStyle.codeBlockBackgroundColor,
          borderColor: textStyle.dividerColor,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          { borderBottomColor: themeColorWithAlpha(textStyle.codeColor, 0.2) },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.label,
            {
              color: codeHeaderColor(textStyle, 4.5),
              fontSize: textStyle.fontSize * 0.9 * 0.85,
            },
          ]}
        >
          {props.label}
        </Text>
        <View style={styles.actions}>{props.actions}</View>
      </View>
      {props.children}
    </View>
  );
}

/** A header icon; `active` draws it at full strength, as the native wrap toggle when on. */
export function CodeBlockHeaderButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly active?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      style={styles.action}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={14}
        tintColor={props.active ? props.textStyle.codeColor : codeHeaderColor(props.textStyle, 3)}
        type="monochrome"
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  block: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    minHeight: 44,
    paddingStart: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flexShrink: 1, fontWeight: "500" },
  actions: { flexDirection: "row", alignItems: "center" },
  action: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
