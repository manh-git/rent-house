/**
 * Dải thông tin phía trên kết quả tìm kiếm:
 *  - Đang tìm trong bán kính bao nhiêu, quanh địa danh/phường/quận nào
 *  - Đã nới bán kính chưa (kèm câu giải thích cho người dùng)
 *  - Các yêu cầu chưa lọc được (gác xép, nuôi mèo…)
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SearchResponse } from '@/store/search.service';

const formatKm = (value: number): string =>
  `${String(Math.round(value * 10) / 10).replace('.', ',')} km`;

const formatMoney = (raw: string): string => {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  if (value >= 1_000_000) {
    return `${String(Math.round((value / 1_000_000) * 10) / 10).replace('.', ',')} triệu`;
  }
  return `${Math.round(value / 1000)}k`;
};

export default function SearchSummary({ result }: { result: SearchResponse }) {
  const { geo, filters, meta } = result;
  const lines: { icon: keyof typeof Ionicons.glyphMap; text: string; tone: 'info' | 'warn' }[] = [];

  if (geo.mode === 'radius' && geo.center && geo.radius_km !== null) {
    const sourceSuffix = geo.radius_source === 'default' ? ' (mặc định)' : '';
    lines.push({
      icon: 'navigate-circle-outline',
      text: `Trong bán kính ${formatKm(geo.radius_km)} quanh ${geo.center.name}${sourceSuffix}`,
      tone: 'info',
    });

    const lastRadiusStep = [...geo.relaxed].reverse().find((step) => step.field === 'radius_km');
    if (lastRadiusStep) {
      lines.push({
        icon: 'resize-outline',
        text:
          lastRadiusStep.to === 'không giới hạn'
            ? `Không có phòng trong ${formatKm(geo.radius_km)} — đang hiện các tin xa hơn`
            : `Không có phòng trong ${formatKm(geo.radius_km)} — đã mở rộng đến ${lastRadiusStep.to.replace('.', ',')} km`,
        tone: 'warn',
      });
    }
  } else if (geo.mode === 'ward') {
    const area = filters.ward_name ?? (filters.district_name ? `quận ${filters.district_name}` : null);
    if (area) {
      lines.push({ icon: 'location-outline', text: `Khu vực: ${area}`, tone: 'info' });
    }
  } else if (filters.location?.mode === 'radius') {
    lines.push({
      icon: 'help-circle-outline',
      text: 'Chưa tra được địa danh này — đang tìm theo nội dung tin đăng',
      tone: 'warn',
    });
  }

  const unmatched = filters.unmatched_terms ?? [];
  if (unmatched.length > 0) {
    lines.push({
      icon: 'alert-circle-outline',
      text: `Xếp hạng theo mô tả: ${unmatched.join(', ')}`,
      tone: 'warn',
    });
  }

  // Các bước nới lỏng khác (giá / tiện ích / khu vực)
  const priceStep = [...meta.relaxed].reverse().find((step) => step.field === 'price_max');
  if (priceStep) {
    lines.push({
      icon: 'pricetag-outline',
      text: `Không có phòng dưới ${formatMoney(priceStep.from)} — đã mở rộng đến ${formatMoney(priceStep.to)}`,
      tone: 'warn',
    });
  }

  if (meta.relaxed.some((step) => step.field === 'amenities')) {
    lines.push({
      icon: 'options-outline',
      text: 'Đã bỏ một số yêu cầu tiện ích để có kết quả',
      tone: 'warn',
    });
  }

  if (meta.relaxed.some((step) => step.field === 'gender')) {
    lines.push({
      icon: 'people-outline',
      text: 'Đã bỏ yêu cầu về giới tính để có thêm kết quả',
      tone: 'warn',
    });
  }

  if (meta.relaxed.some((step) => step.field === 'ward_id')) {
    lines.push({
      icon: 'map-outline',
      text: 'Đã mở rộng ra ngoài khu vực đã chọn',
      tone: 'warn',
    });
  }

  return (
    <View style={styles.box}>
      <View style={styles.headerRow}>
        <Text style={styles.countText}>{meta.total} kết quả</Text>
        {geo.distance_weight !== null && geo.mode === 'radius' && (
          <Text style={styles.rankText}>
            {geo.distance_weight >= 0.5 ? 'ưu tiên gần nhất' : 'ưu tiên ngữ nghĩa'}
          </Text>
        )}
      </View>

      {lines.map((line, index) => (
        <View key={`${line.text}-${index}`} style={styles.line}>
          <Ionicons
            name={line.icon}
            size={14}
            color={line.tone === 'warn' ? '#B45309' : '#4F46E5'}
          />
          <Text style={[styles.lineText, line.tone === 'warn' && styles.lineTextWarn]}>
            {line.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: '#EEF2FF',
    gap: 5,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  countText: { fontSize: 12, fontWeight: '700', color: '#3730A3' },
  rankText: { fontSize: 10, color: '#6366F1' },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 5 },
  lineText: { flex: 1, fontSize: 12, color: '#3730A3', lineHeight: 17 },
  lineTextWarn: { color: '#92400E' },
});
