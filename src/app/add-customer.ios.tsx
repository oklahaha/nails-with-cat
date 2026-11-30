/**
 * Add Customer — SwiftUI Form. Saved in the background (saveCustomer), then
 * offers to book them.
 */
import {
  Form,
  Section,
  Text,
  TextField,
  useNativeState,
} from '@expo/ui/swift-ui';
import {
  foregroundStyle,
  scrollDismissesKeyboard,
} from '@expo/ui/swift-ui/modifiers';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { scaledFont } from '@/components/swiftui/scaledFont';
import { SourcePicker } from '@/components/swiftui/SourcePicker';
import { SwiftModal } from '@/components/swiftui/SwiftModal';
import { colors } from '@/constants/theme';
import { saveCustomer } from '@/hooks/customerWrites';
import { findCachedCustomer } from '@/hooks/useCustomers';
import { showAlert } from '@/utils/alert';
import { customerInputErrors } from '@/utils/customerEdit';

type Field = 'name' | 'phone';

function close() {
  if (router.canGoBack()) router.back();
  else router.replace('/customers');
}

export default function AddCustomerScreen() {
  const params = useLocalSearchParams<{ name?: string; phone?: string }>();
  const nameText = useNativeState(params.name ?? '');
  const phoneText = useNativeState(params.phone ?? '');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [source, setSource] = useState('');

  const validate = (): Partial<Record<Field, string>> =>
    customerInputErrors(
      nameText.get(),
      phoneText.get(),
      (typed) => findCachedCustomer({ name: typed }) != null
    );

  const handleSubmit = () => {
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // Shows in the list at once and is sent in the background; a failure is reported then
    const created = saveCustomer({
      name: nameText.get().trim(),
      phone: phoneText.get(),
      ...(source ? { source } : {}),
    });
    showAlert('新增預約？', `要為 ${created.name} 新增預約嗎？`, [
      { text: '稍後', style: 'cancel', onPress: close },
      {
        text: '新增預約',
        onPress: () =>
          router.replace({
            pathname: '/add-appointment',
            params: { customerName: created.name },
          }),
      },
    ]);
  };

  return (
    <SwiftModal onClose={close} onSave={handleSubmit}>
      <Form modifiers={[scrollDismissesKeyboard('immediately')]}>
        <Section title="顧客資料">
          <TextField
            placeholder="顧客姓名"
            text={nameText}
            onTextChange={() =>
              setErrors((prev) => {
                if (!prev.name) return prev;
                const next = { ...prev };
                delete next.name;
                return next;
              })
            }
          />
          {errors.name ? (
            <Text modifiers={[scaledFont(13), foregroundStyle(colors.danger)]}>{errors.name}</Text>
          ) : null}

          <TextField
            placeholder="電話（例如 91234567）"
            text={phoneText}
            onTextChange={() =>
              setErrors((prev) => {
                if (!prev.phone) return prev;
                const next = { ...prev };
                delete next.phone;
                return next;
              })
            }
          />
          {errors.phone ? (
            <Text modifiers={[scaledFont(13), foregroundStyle(colors.danger)]}>{errors.phone}</Text>
          ) : (
            <Text
              modifiers={[
                scaledFont(12),
                foregroundStyle({ type: 'hierarchical', style: 'secondary' }),
              ]}
            >
              香港號碼會自動加上 852，方便 WhatsApp。
            </Text>
          )}
        </Section>
        <Section footer={<Text>顧客怎樣知道這裡，用來分析哪個來源的新客較常回頭（可選填）</Text>}>
          <SourcePicker value={source} onChange={setSource} />
        </Section>
      </Form>
    </SwiftModal>
  );
}
