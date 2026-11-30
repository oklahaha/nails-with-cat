/**
 * 時間表 (iOS): the title, segmented 日/週/月 picker, 今日, ‹ › and + button
 * around the calendar pages, which TimetablePager slides between as in iOS
 * Calendar.
 */
import {
  Button,
  HStack,
  Picker,
  ProgressView,
  Spacer,
  Text,
  useNativeState,
  VStack,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  buttonBorderShape,
  foregroundStyle,
  frame,
  kerning,
  labelStyle,
  lineLimit,
  minimumScaleFactor,
  padding,
  pickerStyle,
  symbolEffect,
  tag,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import {
  shiftAnchor,
  timetableRange,
  type ViewMode,
} from '@/components/calendar/timetablePages';
import { scaledFont } from '@/components/swiftui/scaledFont';
import { SwiftFab } from '@/components/swiftui/SwiftFab';
import { SwiftHost } from '@/components/swiftui/SwiftHost';
import { SwiftStateContent } from '@/components/swiftui/SwiftStateView';
import { TimetablePager } from '@/components/swiftui/TimetablePager';
import { glassButton } from '@/components/swiftui/glass';
import { colors, spacing } from '@/constants/theme';
import { prefetchAppointments, useAppointments } from '@/hooks/useAppointments';
import { useMotionAllowed } from '@/hooks/useReduceMotion';
import { useTabBarLayout } from '@/hooks/useTabBarVisibility';
import { useTabReselect } from '@/hooks/useTabReselect';
import {
  addMonths,
  formatMonthTitle,
  formatWeekTitle,
  startOfWeek,
  todayIsoDate,
} from '@/utils/dates';
import { formatDateHeader } from '@/utils/groupByDate';

/** SF Symbols' rotate effect needs iOS 18. */
const CAN_ROTATE_ICON = Number.parseInt(String(Platform.Version), 10) >= 18;

export default function TimetableScreen() {
  const [mode, setMode] = useState<ViewMode>('month');
  const [anchor, setAnchor] = useState(todayIsoDate);

  const range = useMemo(() => timetableRange(anchor), [anchor]);

  // The pages read this range from the cache; this loads it and reports progress
  const { loading, reloading, error, reload } = useAppointments(range);

  // The reload icon spins while loading, once Reduce Motion is known to be off
  const motionAllowed = useMotionAllowed();
  const spinIcon = CAN_ROTATE_ICON && motionAllowed;
  const iconSpinning = useNativeState(false);
  // The first load spins it too, over the empty calendar, which is the skeleton
  const busy = loading || reloading;
  useEffect(() => {
    iconSpinning.set(busy);
  }, [busy, iconSpinning]);

  // Once this month is on screen, load the months either side so paging is instant
  useEffect(() => {
    if (loading) return;
    prefetchAppointments(timetableRange(addMonths(anchor, 1)));
    prefetchAppointments(timetableRange(addMonths(anchor, -1)));
  }, [anchor, loading]);

  // Each page starts with the tab bar shown: a page left mid-scroll (or a
  // loading one, which can't scroll it back) mustn't leave it hidden
  const { setHidden: setTabBarHidden } = useTabBarLayout();
  useEffect(() => {
    setTabBarHidden(false);
  }, [anchor, mode, setTabBarHidden]);

  const step = (direction: 1 | -1) => setAnchor(shiftAnchor(mode, anchor, direction));

  // Tapping the 時間表 tab again goes back to the month, from a day or week
  useTabReselect(() => setMode('month'));

  const openDay = (date: string) => {
    setAnchor(date);
    setMode('day');
  };

  const title =
    mode === 'month'
      ? formatMonthTitle(anchor)
      : mode === 'week'
        ? formatWeekTitle(anchor)
        : formatDateHeader(anchor);

  // The Host's safe area keeps all of this clear of the status bar and the floating tab bar
  return (
    <SwiftHost style={{ backgroundColor: colors.background }}>
      <ZStack
        alignment="bottomTrailing"
        modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity })]}
      >
        <VStack spacing={0} modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'top' })]}>
          <HStack
            spacing={spacing.sm}
            modifiers={[padding({ top: spacing.md, horizontal: spacing.md })]}
          >
            <Text
              modifiers={[
                scaledFont(22, 'bold'),
                kerning(-0.3),
                foregroundStyle(colors.text),
                lineLimit(1),
                minimumScaleFactor(0.6),
              ]}
            >
              {title}
            </Text>
            <Spacer />
            {/* Without the spinning icon (Reduce Motion): still text on the first load */}
            {loading && !spinIcon ? (
              <Text modifiers={[scaledFont(13), foregroundStyle(colors.textSecondary)]}>載入中…</Text>
            ) : reloading && !spinIcon ? (
              <ProgressView />
            ) : null}
            <Button
              label={loading ? '載入時間表中' : '重新載入'}
              systemImage="arrow.clockwise"
              onPress={() => void reload()}
              modifiers={[
                glassButton(),
                buttonBorderShape('circle'),
                labelStyle('iconOnly'),
                tint(colors.textSecondary),
                ...(spinIcon
                  ? [symbolEffect({ effect: 'rotate' as const }, { isActive: iconSpinning })]
                  : []),
              ]}
            />
            <Button
              label="今日"
              onPress={() => setAnchor(todayIsoDate())}
              modifiers={[
                glassButton(),
                buttonBorderShape('capsule'),
                tint(colors.accent),
              ]}
            />
          </HStack>

          <HStack
            modifiers={[
              padding({ top: spacing.md, bottom: spacing.sm, horizontal: spacing.md }),
            ]}
          >
            <Picker
              label="檢視"
              selection={mode}
              onSelectionChange={(value) => setMode(value as ViewMode)}
              modifiers={[pickerStyle('segmented'), frame({ width: 168 })]}
            >
              <Text modifiers={[tag('day')]}>日</Text>
              <Text modifiers={[tag('week')]}>週</Text>
              <Text modifiers={[tag('month')]}>月</Text>
            </Picker>
            <Spacer />
            <HStack spacing={spacing.sm}>
              {mode === 'week' ? (
                // The open times from this week on, as an Instagram story or text
                <Button
                  label="匯出可約時間"
                  systemImage="square.and.arrow.up"
                  onPress={() =>
                    router.push({ pathname: '/available-slots', params: { week: startOfWeek(anchor) } })
                  }
                  modifiers={[
                    glassButton(),
                    buttonBorderShape('circle'),
                    labelStyle('iconOnly'),
                    tint(colors.accent),
                  ]}
                />
              ) : null}
              <Button
                label="上一頁"
                systemImage="chevron.left"
                onPress={() => step(-1)}
                modifiers={[
                  glassButton(),
                  buttonBorderShape('circle'),
                  labelStyle('iconOnly'),
                  tint(colors.text),
                ]}
              />
              <Button
                label="下一頁"
                systemImage="chevron.right"
                onPress={() => step(1)}
                modifiers={[
                  glassButton(),
                  buttonBorderShape('circle'),
                  labelStyle('iconOnly'),
                  tint(colors.text),
                ]}
              />
            </HStack>
          </HStack>

          {error ? (
            <SwiftStateContent
              title="未能載入時間表"
              message={error}
              systemImage="exclamationmark.triangle"
              action={{ label: '重試', onPress: () => void reload() }}
            />
          ) : (
            // Swipe for the next / previous month, week or day, as in iOS Calendar
            // While loading, its days read 載入中 to VoiceOver, and so does the reload button
            <TimetablePager mode={mode} anchor={anchor} onAnchorChange={setAnchor} onPressDay={openDay} />
          )}
        </VStack>

        <SwiftFab date={mode === 'day' ? anchor : undefined} />
      </ZStack>
    </SwiftHost>
  );
}
