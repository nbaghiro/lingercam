import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";

import { uses24HourClock } from "@/copy";

interface AndroidPick {
    value: Date;
    zone: string;
    minimum?: Date;
    maximum?: Date;
    onPick: (at: Date) => void;
}

export function pickOnAndroid({ value, zone, minimum, maximum, onPick }: AndroidPick): void {
    DateTimePickerAndroid.open({
        value,
        timeZoneName: zone,
        mode: "date",
        ...(minimum ? { minimumDate: minimum } : {}),
        ...(maximum ? { maximumDate: maximum } : {}),
        onValueChange: (_, day) => {
            DateTimePickerAndroid.open({
                value: day,
                timeZoneName: zone,
                mode: "time",
                is24Hour: uses24HourClock(),
                minuteInterval: 5,
                onValueChange: (__, time) => onPick(time),
            });
        },
    });
}
