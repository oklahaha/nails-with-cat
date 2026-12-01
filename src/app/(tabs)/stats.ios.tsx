/**
 * 統計 — SwiftUI Form dashboard with Swift Charts (`Chart`), split by a
 * segmented control into 總覽, 顧客 and, with fresh analysis results, 預測
 * and 洞察. Calculations from utils/stats.ts, utils/customerAnalytics.ts and
 * utils/analysisSummary.ts.
 */
import { Form, NavigationStack, Picker, Section, Text } from '@expo/ui/swift-ui';
import {
  listRowBackground,
  navigationTitle,
  pickerStyle,
  refreshable,
  tag,
} from '@expo/ui/swift-ui/modifiers';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';

import { signOut, useSession } from '@/auth/session';
import { DeleteConfirmButton } from '@/components/swiftui/DeleteConfirmButton';
import { SwiftHost } from '@/components/swiftui/SwiftHost';
import { useHideTabBarOnScrollModifiers } from '@/components/swiftui/hideTabBarOnScroll';
import { StatsSkeleton } from '@/components/swiftui/SwiftSkeleton';
import { SwiftStateView } from '@/components/swiftui/SwiftStateView';
import { CustomersTab } from '@/components/swiftui/stats/CustomersTab';
import { ForecastTab } from '@/components/swiftui/stats/ForecastTab';
import { InsightsTab } from '@/components/swiftui/stats/InsightsTab';
import { OverviewTab } from '@/components/swiftui/stats/OverviewTab';
import { useAppointments } from '@/hooks/useAppointments';
import { useCustomerAnalytics } from '@/hooks/useCustomerAnalytics';
import { useCustomers } from '@/hooks/useCustomers';
import { useToday } from '@/hooks/useNow';
import {
  expectedReturns,
  findings,
  hasSummary,
  modelCheck,
  newCustomerReturn,
  newCustomerSources,
  nextServices,
  revenuePerHour,
  revenueShares,
  visitRhythm,
  workload,
} from '@/utils/analysisSummary';
import {
  atRiskCustomers,
  dueSoonCustomers,
  hasFreshAnalytics,
  recentWeeklyBookings,
  segmentSummary,
  visitDistribution,
} from '@/utils/customerAnalytics';
import { addMonths } from '@/utils/dates';
import {
  busyHeatmap,
  customerStats,
  lapsedCustomers,
  monthStats,
  recentMonths,
  serviceBreakdown,
  topCustomers,
  topCustomersShare,
} from '@/utils/stats';

const MONTH_COUNT = 12;
const LAPSED_MIN_VISITS = 2;
const LAPSED_MIN_DAYS = 42;
const TOP_LIMIT = 8;

type StatsTab = 'overview' | 'customers' | 'forecast' | 'insights';

export default function StatsScreen() {
  const today = useToday();
  const months = useMemo(() => recentMonths(MONTH_COUNT, today), [today]);
  const { appointments, loading, error, reload } = useAppointments({
    from: addMonths(today, 1 - MONTH_COUNT),
  });
  const { customers } = useCustomers();
  const email = useSession()?.email;
  const { analytics, reload: reloadAnalytics } = useCustomerAnalytics();
  const [picked, setSelected] = useState(months[months.length - 1]);
  const selected = months.includes(picked) ? picked : months[months.length - 1];
  const [pickedTab, setTab] = useState<StatsTab>('overview');
  const hideTabBarOnScroll = useHideTabBarOnScrollModifiers({ enabled: !loading });

  const monthly = useMemo(
    () => months.map((m) => monthStats(appointments, m, today)),
    [appointments, months, today]
  );
  const services = useMemo(
    () => serviceBreakdown(appointments, selected),
    [appointments, selected]
  );
  const heatmap = useMemo(() => busyHeatmap(appointments, today), [appointments, today]);
  const perCustomer = useMemo(() => customerStats(appointments, today), [appointments, today]);
  const top = useMemo(() => topCustomers(perCustomer, TOP_LIMIT), [perCustomer]);
  const topShare = useMemo(() => topCustomersShare(perCustomer, TOP_LIMIT), [perCustomer]);
  const lapsed = useMemo(
    () =>
      lapsedCustomers(
        perCustomer,
        { minVisits: LAPSED_MIN_VISITS, minDays: LAPSED_MIN_DAYS },
        today
      ),
    [perCustomer, today]
  );
  // Null when the nightly results are missing or stale: 久未回來 shows instead
  const insights = useMemo(() => {
    if (!hasFreshAnalytics(analytics, today)) return null;
    return {
      updatedAt: analytics.updatedAt,
      atRisk: atRiskCustomers(analytics, customers, appointments),
      dueSoon: dueSoonCustomers(analytics, customers, appointments, today),
      segments: segmentSummary(analytics),
      visitCounts: visitDistribution(analytics),
      totalClv: analytics.customers.reduce((sum, c) => sum + c.clv12m, 0),
      forecast: analytics.forecast,
    };
  }, [analytics, customers, appointments, today]);
  // 洞察: the 分析摘要 numbers, from the same fresh run (older runs have none)
  const summary = useMemo(() => {
    if (!hasFreshAnalytics(analytics, today) || !hasSummary(analytics)) return null;
    return {
      updatedAt: analytics.updatedAt,
      findings: findings(analytics),
      expectedReturns: expectedReturns(analytics),
      rhythm: visitRhythm(analytics),
      newCustomers: newCustomerReturn(analytics),
      revenueShares: revenueShares(analytics),
      revenuePerHour: revenuePerHour(analytics),
      nextServices: nextServices(analytics),
      workload: workload(analytics),
      modelCheck: modelCheck(analytics),
    };
  }, [analytics, today]);
  const sources = useMemo(() => newCustomerSources(customers, today), [customers, today]);
  // Results that exist but are too old to show: say so instead of hiding them silently
  const staleSince =
    analytics?.updatedAt && analytics.customers.length > 0 && !insights ? analytics.updatedAt : null;
  const recentAverage = useMemo(
    () => recentWeeklyBookings(appointments, today),
    [appointments, today]
  );

  if (error && appointments.length === 0) {
    return (
      <SwiftStateView
        title="未能載入統計"
        message={error}
        systemImage="exclamationmark.triangle"
        action={{ label: '重試', onPress: () => void reload() }}
      />
    );
  }

  const hasForecast = (insights?.forecast.length ?? 0) > 0;
  // Falls back if the results went stale while 預測 or 洞察 was showing
  const tab =
    (pickedTab === 'forecast' && !hasForecast) || (pickedTab === 'insights' && !summary)
      ? 'overview'
      : pickedTab;

  // An analysis row knows its 顧客ID; a row built from bookings has only the name
  const openCustomer = (name: string, id?: string) => {
    const key = id || customers.find((c) => c.name === name)?.id;
    router.push({
      pathname: '/customer-details',
      params: key ? { id: key, name } : { name },
    });
  };

  return (
    <SwiftHost>
      <NavigationStack>
        <Form
          modifiers={[
            navigationTitle('統計'),
            ...hideTabBarOnScroll,
            refreshable(async () => {
              await Promise.all([reload(true), reloadAnalytics()]);
            }),
          ]}
        >
          <Section modifiers={[listRowBackground('clear')]}>
            <Picker
              label="檢視"
              selection={tab}
              onSelectionChange={(value) => setTab(value as StatsTab)}
              modifiers={[pickerStyle('segmented')]}
            >
              <Text modifiers={[tag('overview')]}>總覽</Text>
              <Text modifiers={[tag('customers')]}>顧客</Text>
              {hasForecast ? <Text modifiers={[tag('forecast')]}>預測</Text> : null}
              {summary ? <Text modifiers={[tag('insights')]}>洞察</Text> : null}
            </Picker>
          </Section>

          {loading ? <StatsSkeleton overview={tab === 'overview'} /> : null}
          {tab === 'overview' && !loading ? (
            <OverviewTab
              months={months}
              monthly={monthly}
              selected={selected}
              onSelect={setSelected}
              services={services}
              heatmap={heatmap}
            />
          ) : null}
          {tab === 'customers' && !loading ? (
            <CustomersTab
              insights={insights}
              today={today}
              top={top}
              topShare={topShare}
              lapsed={lapsed}
              lapsedRule={`來過 ${LAPSED_MIN_VISITS} 次或以上、超過 ${LAPSED_MIN_DAYS / 7} 星期未來，亦未有預約`}
              staleSince={staleSince}
              sources={sources}
              onOpenCustomer={openCustomer}
            />
          ) : null}
          {tab === 'forecast' && insights && !loading ? (
            <ForecastTab
              forecast={insights.forecast}
              today={today}
              recentAverage={recentAverage}
              updatedAt={insights.updatedAt}
            />
          ) : null}
          {tab === 'insights' && summary && !loading ? <InsightsTab insights={summary} /> : null}
          <Section>
            <DeleteConfirmButton
              label="登出"
              title="登出？"
              message={`${email ?? ''} 登出後，要再登入才可以用 App。`}
              confirmLabel="登出"
              onConfirm={signOut}
            />
          </Section>
        </Form>
      </NavigationStack>
    </SwiftHost>
  );
}
