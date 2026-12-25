import {
    ActivityIndicator,
    FlatList,
    Modal,
    Platform,
    Pressable,
    StyleSheet,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useCode, api, asApiError, useLoad, type Loaded, type People, type Person } from "@/api";
import { deviceZone, formatCount, formatTime, problem, t } from "@/copy";
import { forgetGallery, isHiddenPerson } from "@/gallery";
import {
    Button,
    IconButton,
    Notice,
    PhotoImage,
    Text,
    color,
    confirm,
    divider,
    gutter,
    icons,
    haptic,
    hashSource,
    photoSource,
    showToast,
    space,
    ToastHost,
    useCloseOnLeave,
} from "@/ui";

const ROW_HEIGHT = 75;

export function PeopleSheet({
    visible,
    onClose,
    load,
    revealed,
    removeFrom,
    onRemoved,
    onPick,
}: {
    visible: boolean;
    onClose: () => void;
    load: Loaded<People>;
    revealed: boolean;
    removeFrom?: string | undefined;
    onRemoved?: () => void;
    onPick: (person: Person) => void;
}) {
    const insets = useSafeAreaInsets();
    const code = useCode();
    const summary = useLoad(code ? `summary:${code}` : null, () => api.guest.summary(code));
    const limit = summary.data?.guestLimit ?? null;
    const people = load.data?.people;
    const viewer = summary.data?.viewer;
    const hostOnly = summary.data?.visibility === "host-only" && viewer?.role !== "host";
    // A list loaded before the reveal still has everyone's counts.
    const ownOnly = load.data?.ownOnly || (revealed && hostOnly);
    useCloseOnLeave(visible, onClose);

    const remove = removeFrom
        ? (person: Person) => {
              confirm(
                  t("photo.removeGuestTitle", { name: person.name }),
                  t("photo.removeGuestBody"),
                  t("photo.removeGuest", { name: person.name }),
                  () => {
                      api.events
                          .removeGuest(removeFrom, person.id)
                          .then(() => {
                              haptic("success");
                              forgetGallery(code);
                              onRemoved?.();
                              showToast(t("photo.removedGuest", { name: person.name }));
                          })
                          .catch((error: unknown) => showToast(problem(asApiError(error).code)));
                  },
              );
          }
        : undefined;

    const header = !people ? (
        <View style={styles.waiting}>
            {load.error ? (
                <>
                    <Notice>{t("people.loadFailed")}</Notice>
                    <Button
                        label={t("common.retry")}
                        variant="dark"
                        size="compact"
                        loading={load.loading}
                        onPress={load.reload}
                    />
                </>
            ) : (
                <ActivityIndicator color={color.ash} />
            )}
        </View>
    ) : (
        <View style={styles.header}>
            <Text variant="title" accessibilityRole="header">
                {t("people.title", { count: people.length })}
            </Text>
            {limit !== null && summary.data ? (
                <Text variant="small" tone="ash" style={styles.line}>
                    {t("guests.ofLimit", { count: summary.data.guestCount, limit })}
                </Text>
            ) : null}
            <Text variant="small" tone="ash" style={styles.line}>
                {ownOnly
                    ? t("people.bodyOwn")
                    : revealed
                      ? t("people.body")
                      : t(hostOnly ? "people.bodyBeforeOwn" : "people.bodyBefore")}
            </Text>
            {removeFrom ? (
                <Text variant="small" tone="ash" style={styles.line}>
                    {t("people.removeHint")}
                </Text>
            ) : null}
        </View>
    );

    return (
        <Modal
            visible={visible}
            animationType="slide"
            presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
            onRequestClose={onClose}
        >
            <View
                style={[
                    styles.screen,
                    { paddingTop: Platform.OS === "ios" ? 18 : insets.top + space.m },
                ]}
            >
                <View style={styles.top}>
                    <IconButton
                        icon={icons.close}
                        onPress={onClose}
                        accessibilityLabel={t("common.close")}
                    />
                </View>
                <FlatList
                    data={people ?? []}
                    keyExtractor={(person) => person.id}
                    ListHeaderComponent={header}
                    initialNumToRender={14}
                    windowSize={7}
                    contentContainerStyle={{
                        paddingHorizontal: gutter,
                        paddingBottom: insets.bottom + space.xl,
                    }}
                    renderItem={({ item: person }) => {
                        const counted = !ownOnly || person.id === viewer?.guestId;
                        return (
                            <PersonRow
                                person={person}
                                hidden={isHiddenPerson(code, person.id)}
                                counted={counted}
                                canOpen={revealed && counted && person.shots > 0}
                                onRemove={person.host ? undefined : remove}
                                onPick={onPick}
                            />
                        );
                    }}
                />
                <ToastHost />
            </View>
        </Modal>
    );
}

function PersonRow({
    person,
    hidden,
    counted,
    canOpen,
    onRemove,
    onPick,
}: {
    person: Person;
    hidden: boolean;
    counted: boolean;
    canOpen: boolean;
    onRemove: ((person: Person) => void) | undefined;
    onPick: (person: Person) => void;
}) {
    const second = person.host
        ? t("people.host")
        : t("people.joined", { time: formatTime(new Date(person.joinedAt), deviceZone()) });
    const shots = counted ? t("people.shots", { count: person.shots }) : null;
    const face = hidden ? null : person.face;
    return (
        <Pressable
            onPress={canOpen ? () => onPick(person) : undefined}
            onLongPress={onRemove ? () => onRemove(person) : undefined}
            disabled={!canOpen && !onRemove}
            accessibilityRole={canOpen ? "button" : "text"}
            accessibilityLabel={[person.name, second, shots].filter(Boolean).join(", ")}
            accessibilityActions={
                onRemove
                    ? [{ name: "remove", label: t("photo.removeGuest", { name: person.name }) }]
                    : undefined
            }
            onAccessibilityAction={() => onRemove?.(person)}
            style={({ pressed }) => [styles.person, { opacity: pressed ? 0.7 : 1 }]}
        >
            {face ? (
                <PhotoImage
                    source={photoSource(face.thumbUrl, face.id, "thumb")}
                    placeholder={hashSource(face.placeholder)}
                    style={styles.face}
                    contentFit="cover"
                />
            ) : (
                <View style={[styles.face, styles.initial]}>
                    <Text serif variant="name">
                        {person.name.slice(0, 1).toUpperCase()}
                    </Text>
                </View>
            )}
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text weight="medium" numberOfLines={1}>
                    {person.name}
                </Text>
                <Text variant="small" tone="ash" style={styles.second} numberOfLines={1}>
                    {second}
                </Text>
            </View>
            {counted ? (
                <Text serif italic style={styles.shots}>
                    {formatCount(person.shots)}
                </Text>
            ) : null}
        </Pressable>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.night },
    top: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: space.l },
    header: { paddingBottom: space.m },
    waiting: { alignItems: "center", gap: space.m, paddingTop: space.xl },
    line: { marginTop: 6 },
    person: {
        height: ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        ...divider,
    },
    face: { width: 50, height: 50, borderRadius: 25, backgroundColor: color.raised },
    initial: { alignItems: "center", justifyContent: "center" },
    second: { fontSize: 14, lineHeight: 19 },
    shots: { fontSize: 23, lineHeight: 28, color: "#E2DFD8" },
});
