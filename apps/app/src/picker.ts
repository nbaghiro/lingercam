import { wallTime, zonedInstant } from "@linger/core/reveal";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";

import { uses24HourClock } from "@/copy";

// The system pickers read and write the device's clock, but a host picks times on the event's
// clock: the picker shows the event's wall time as if it were local, and the pick goes back
// through the event's zone.

export function toPicker(at: Date, zone: string): Date {
    const w = wallTime(at, zone);
    return new Date(w.year, w.month - 1, w.day, w.hour, w.minute);
}

export function fromPicker(local: Date, zone: string): Date {
    return zonedInstant(
        local.getFullYear(),
        local.getMonth() + 1,
        local.getDate(),
        local.getHours(),
        local.getMinutes(),
        zone,
    );
}

interface AndroidPick {
    value: Date;
    zone: string;
    minimum?: Date;
    maximum?: Date;
    onPick: (at: Date) => void;
}

/**
 * Android has no picker for a date and a time together: its dialogs ask for one, then the other.
 * The time dialog has no limits, and the pick comes back as it was made: moving it quietly to the
 * nearest allowed time would save a time the person never saw, so the caller checks and says why.
 */
export function pickOnAndroid({ value, zone, minimum, maximum, onPick }: AndroidPick): void {
    const local = toPicker(value, zone);
    DateTimePickerAndroid.open({
        value: local,
        mode: "date",
        ...(minimum ? { minimumDate: toPicker(minimum, zone) } : {}),
        ...(maximum ? { maximumDate: toPicker(maximum, zone) } : {}),
        onValueChange: (_, day) => {
            DateTimePickerAndroid.open({
                value: local,
                mode: "time",
                is24Hour: uses24HourClock(),
                minuteInterval: 5,
                onValueChange: (__, time) => {
                    const picked = new Date(day);
                    picked.setHours(time.getHours(), time.getMinutes(), 0, 0);
                    onPick(fromPicker(picked, zone));
                },
            });
        },
    });
}
