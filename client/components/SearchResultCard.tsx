/**
 * Thẻ hiển thị một kết quả tìm kiếm ngữ nghĩa / bán kính.
 *
 * Khoảng cách:
 *  - `geo_source = 'exact'`          -> "cách 1,2 km"
 *  - `geo_source = 'ward_centroid'`  -> "khoảng 1,2 km" (toạ độ là tâm phường)
 */
import React from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SearchHit } from '@/store/search.service';

const formatPrice = (value: number | null): string => {
  if (value === null || value === undefined) return 'Thoả thuận';
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1).replace('.', ',')}tr`;
  }
  return `${Math.round(value / 1000)}k`;
};

/** "cách 1,2 km" hoặc "khoảng 850 m" — đúng theo độ chính xác toạ độ. */
const distanceLabel = (hit: SearchHit): string | null => {
  const text = hit.distance_text ?? (hit.distance_km !== null ? `${hit.distance_km} km` : null);
  if (!text) return null;
  if (hit.geo_source === 'ward_centroid') return `khoảng ${text}`;
  return `cách ${text}`;
};

export default function SearchResultCard({
  hit,
  onPress,
}: {
  hit: SearchHit;
  onPress: () => void;
}) {
  const distance = distanceLabel(hit);
  const address = [hit.address_detail, hit.ward_name].filter(Boolean).join(', ');

  return (
    <TouchableOpacity style={styles.card} onPress={onPress} activeOpacity={0.9}>
      <View style={styles.imageBox}>
        {hit.thumbnail ? (
          <Image source={{ uri: hit.thumbnail }} style={styles.image} resizeMode="cover" />
        ) : (
          <View style={styles.imageFallback}>
            <Ionicons name="image-outline" size={26} color="#D1D5DB" />
          </View>
        )}
        {hit.has_ai_images && (
          <View style={styles.aiBadge}>
            <Ionicons name="sparkles" size={9} color="#fff" />
            <Text style={styles.aiBadgeText}>AI</Text>
          </View>
        )}
      </View>

      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={2}>
          {hit.title ?? 'Tin đăng'}
        </Text>

        <View style={styles.priceRow}>
          <Text style={styles.price}>{formatPrice(hit.price)}</Text>
          <Text style={styles.priceUnit}>/tháng</Text>
        </View>

        <View style={styles.metaRow}>
          {hit.area_size !== null && (
            <View style={styles.metaItem}>
              <Ionicons name="expand-outline" size={12} color="#6B7280" />
              <Text style={styles.metaText}>{Number(hit.area_size)}m²</Text>
            </View>
          )}
          {hit.bedrooms !== null && (
            <View style={styles.metaItem}>
              <Ionicons name="bed-outline" size={12} color="#6B7280" />
              <Text style={styles.metaText}>{hit.bedrooms} PN</Text>
            </View>
          )}
          {hit.bathrooms !== null && (
            <View style={styles.metaItem}>
              <Ionicons name="water-outline" size={12} color="#6B7280" />
              <Text style={styles.metaText}>{hit.bathrooms} WC</Text>
            </View>
          )}
        </View>

        {address.length > 0 && (
          <View style={styles.addressRow}>
            <Ionicons name="location-outline" size={12} color="#9CA3AF" />
            <Text style={styles.addressText} numberOfLines={1}>
              {address}
            </Text>
          </View>
        )}

        {distance && (
          <View style={styles.distanceChip}>
            <Ionicons name="navigate-outline" size={11} color="#4F46E5" />
            <Text style={styles.distanceText} numberOfLines={1}>
              {distance}
              {hit.geo_source === 'ward_centroid' ? ' · ước tính theo phường' : ''}
            </Text>
          </View>
        )}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 14,
    marginHorizontal: 16,
    marginBottom: 10,
    padding: 10,
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  imageBox: { width: 96, height: 96, borderRadius: 10, overflow: 'hidden', position: 'relative' },
  image: { width: '100%', height: '100%' },
  imageFallback: {
    width: '100%',
    height: '100%',
    backgroundColor: '#F3F4F6',
    justifyContent: 'center',
    alignItems: 'center',
  },
  aiBadge: {
    position: 'absolute',
    top: 5,
    right: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(124,58,237,0.92)',
    borderRadius: 8,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  aiBadgeText: { color: '#fff', fontSize: 8, fontWeight: '700' },
  body: { flex: 1, justifyContent: 'space-between' },
  title: { fontSize: 13.5, fontWeight: '600', color: '#111', marginBottom: 2 },
  priceRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  price: { fontSize: 16, fontWeight: '800', color: '#4F46E5' },
  priceUnit: { fontSize: 11, color: '#6B7280', marginBottom: 1 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  metaText: { fontSize: 11, color: '#6B7280' },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 },
  addressText: { fontSize: 11, color: '#9CA3AF', flex: 1 },
  distanceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 3,
    marginTop: 4,
    backgroundColor: '#EEF2FF',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  distanceText: { fontSize: 11, color: '#4F46E5', fontWeight: '600' },
});
