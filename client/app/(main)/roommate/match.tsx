/**
 * Trang TÌM BẠN Ở GHÉP bằng ngữ nghĩa.
 *
 * Người dùng gõ câu tự nhiên ("tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ,
 * không hút thuốc") hoặc dùng bộ lọc nhanh. Backend tách bộ lọc CỨNG
 * (giới tính / ngân sách / tuổi / khu vực) rồi xếp hạng phần còn lại bằng
 * vector tương đồng ngữ nghĩa — giống tìm kiếm phòng trọ.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, FlatList, Image,
  StyleSheet, ActivityIndicator, SafeAreaView, Platform, RefreshControl,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  matchRoommateProfilesAPI,
  type RoommateMatchHit,
  type RoommateMatchResponse,
} from '@/store/roommate.service';
import { useAuth } from '@/store/authStore';

const GENDER_LABEL: Record<string, string> = {
  male: 'Nam',
  female: 'Nữ',
  other: 'Khác',
  any: 'Không yêu cầu',
};

const GENDER_OPTIONS: Array<{ key: 'male' | 'female' | 'other' | ''; label: string }> = [
  { key: '', label: 'Tất cả' },
  { key: 'female', label: 'Nữ' },
  { key: 'male', label: 'Nam' },
  { key: 'other', label: 'Khác' },
];

const BUDGET_OPTIONS: Array<{ key: number | null; label: string }> = [
  { key: null, label: 'Mọi mức giá' },
  { key: 1_500_000, label: 'Dưới 1,5tr' },
  { key: 2_000_000, label: 'Dưới 2tr' },
  { key: 3_000_000, label: 'Dưới 3tr' },
  { key: 5_000_000, label: 'Dưới 5tr' },
];

const formatMoney = (v: number | null) => {
  if (v === null || v === undefined) return 'Thỏa thuận';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace('.0', '')} triệu/tháng`;
  return `${Math.round(v / 1000)}k/tháng`;
};

const EXAMPLE_QUERIES = [
  'tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ, không hút thuốc',
  'sinh viên ở ghép giá rẻ dưới 2 triệu gần Bách Khoa',
  'người đi làm thuê căn hộ có gym trên 5 triệu',
  'ở ghép khu Tây Hồ, thích yên tĩnh, nuôi mèo',
];

function ProfileCard({ item, onPress }: { item: RoommateMatchHit; onPress: () => void }) {
  const similarityPct =
    item.similarity !== null ? Math.round(Math.min(1, Math.max(0, item.similarity)) * 100) : null;

  return (
    <TouchableOpacity style={styles.card} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.cardHeader}>
        {item.avatar_url ? (
          <Image source={{ uri: item.avatar_url }} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback]}>
            <Ionicons name="person" size={22} color="#7C3AED" />
          </View>
        )}

        <View style={styles.cardTitleBox}>
          <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
          <View style={styles.metaRow}>
            {item.gender && (
              <View style={styles.tag}>
                <Ionicons
                  name={item.gender === 'female' ? 'female' : 'male'}
                  size={11}
                  color="#534AB7"
                />
                <Text style={styles.tagText}>{GENDER_LABEL[item.gender]}</Text>
              </View>
            )}
            {item.age !== null && (
              <View style={styles.tag}>
                <Text style={styles.tagText}>{item.age} tuổi</Text>
              </View>
            )}
            {item.ward_name && (
              <View style={styles.tag}>
                <Ionicons name="location-outline" size={11} color="#534AB7" />
                <Text style={styles.tagText} numberOfLines={1}>{item.ward_name}</Text>
              </View>
            )}
          </View>
        </View>

        {similarityPct !== null && (
          <View style={styles.scoreBox}>
            <Text style={styles.scoreValue}>{similarityPct}%</Text>
            <Text style={styles.scoreLabel}>phù hợp</Text>
          </View>
        )}
      </View>

      <View style={styles.budgetRow}>
        <Ionicons name="wallet-outline" size={14} color="#085041" />
        <Text style={styles.budgetText}>{formatMoney(item.budget)}</Text>
        {item.occupation ? (
          <Text style={styles.occupation} numberOfLines={1}>· {item.occupation}</Text>
        ) : null}
      </View>

      {item.habits ? (
        <Text style={styles.habits} numberOfLines={3}>{item.habits}</Text>
      ) : null}
    </TouchableOpacity>
  );
}

export default function RoommateMatchScreen() {
  const router = useRouter();
  const user = useAuth((s) => s.user);

  const [query, setQuery] = useState('');
  const [gender, setGender] = useState<'male' | 'female' | 'other' | ''>('');
  const [budgetMax, setBudgetMax] = useState<number | null>(null);

  const [result, setResult] = useState<RoommateMatchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await matchRoommateProfilesAPI({
        q: query.trim() || undefined,
        limit: 20,
        ...(gender ? { gender } : {}),
        ...(budgetMax !== null ? { budget_max: budgetMax } : {}),
        ...(user?.id ? { exclude_user_id: Number(user.id) } : {}),
      });
      setResult(res);
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Không tìm được hồ sơ phù hợp.');
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [query, gender, budgetMax, user?.id]);

  // Lần đầu vào trang: lấy gợi ý chung
  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hits = result?.data ?? [];
  const meta = result?.meta;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()}>
          <Ionicons name="arrow-back" size={24} color="#111" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Tìm bạn ở ghép</Text>
        <View style={{ width: 24 }} />
      </View>

      {/* Thanh tìm kiếm ngữ nghĩa */}
      <View style={styles.searchBox}>
        <Ionicons name="sparkles-outline" size={18} color="#7C3AED" />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Ví dụ: tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ"
          placeholderTextColor="#9CA3AF"
          returnKeyType="search"
          onSubmitEditing={search}
        />
        <TouchableOpacity style={styles.searchBtn} onPress={search} disabled={loading}>
          {loading ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Ionicons name="search" size={18} color="#fff" />
          )}
        </TouchableOpacity>
      </View>

      {/* Bộ lọc nhanh (lọc CỨNG) */}
      <View style={styles.filterRow}>
        {GENDER_OPTIONS.map((o) => (
          <TouchableOpacity
            key={o.key || 'all'}
            style={[styles.chip, gender === o.key && styles.chipActive]}
            onPress={() => setGender(o.key)}
          >
            <Text style={[styles.chipText, gender === o.key && styles.chipTextActive]}>
              {o.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={styles.filterRow}>
        {BUDGET_OPTIONS.map((o) => (
          <TouchableOpacity
            key={String(o.key)}
            style={[styles.chip, budgetMax === o.key && styles.chipActive]}
            onPress={() => setBudgetMax(o.key)}
          >
            <Text style={[styles.chipText, budgetMax === o.key && styles.chipTextActive]}>
              {o.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Trạng thái tìm kiếm */}
      {meta && (
        <View style={styles.statusBar}>
          <Text style={styles.statusText}>
            {meta.total} hồ sơ · {meta.vector_used ? 'xếp hạng ngữ nghĩa' : 'xếp hạng từ khoá'} ·{' '}
            {meta.took_ms}ms
          </Text>
        </View>
      )}

      {meta && meta.relaxed.length > 0 && (
        <View style={styles.warnBox}>
          <Ionicons name="information-circle-outline" size={15} color="#92400E" />
          <Text style={styles.warnText}>
            Không có hồ sơ khớp hoàn toàn — đã nới lỏng:{' '}
            {meta.relaxed.map((r) => r.field).join(', ')}
          </Text>
        </View>
      )}

      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {!loading && !error && hits.length === 0 && (
        <View style={styles.emptyBox}>
          <Ionicons name="people-outline" size={42} color="#C4C1D9" />
          <Text style={styles.emptyTitle}>Chưa có hồ sơ phù hợp</Text>
          <Text style={styles.emptyText}>Thử bỏ bớt bộ lọc hoặc mô tả khác đi nhé.</Text>
          {query.trim() === '' && (
            <View style={styles.exampleBox}>
              <Text style={styles.exampleTitle}>Thử một trong các câu sau:</Text>
              {EXAMPLE_QUERIES.map((q) => (
                <TouchableOpacity key={q} onPress={() => setQuery(q)}>
                  <Text style={styles.exampleItem}>· {q}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      )}

      <FlatList
        data={hits}
        keyExtractor={(item) => String(item.request_id)}
        renderItem={({ item }) => (
          <ProfileCard
            item={item}
            onPress={() =>
              // Mở hồ sơ người đăng để nhắn tin / xem thông tin
              router.push(`/profile/${item.sender_id}` as any)
            }
          />
        )}
        contentContainerStyle={styles.listContent}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={search} />}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F7F7FB' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12,
  },
  headerTitle: { fontSize: 17, fontWeight: '700', color: '#111' },

  searchBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 10, paddingHorizontal: 12,
    backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#E5E7EB',
  },
  searchInput: { flex: 1, paddingVertical: Platform.OS === 'ios' ? 12 : 8, fontSize: 14, color: '#111' },
  searchBtn: {
    width: 34, height: 34, borderRadius: 10, backgroundColor: '#7C3AED',
    alignItems: 'center', justifyContent: 'center',
  },

  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, marginBottom: 8 },
  chip: {
    borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#fff',
    borderRadius: 18, paddingHorizontal: 12, paddingVertical: 6,
  },
  chipActive: { borderColor: '#7C3AED', backgroundColor: '#F5F3FF' },
  chipText: { fontSize: 12, color: '#6B7280' },
  chipTextActive: { color: '#7C3AED', fontWeight: '700' },

  statusBar: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 6 },
  statusText: { fontSize: 11, color: '#9CA3AF' },

  warnBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 6,
    marginHorizontal: 16, marginBottom: 8, padding: 10,
    backgroundColor: '#FFFBEB', borderRadius: 10, borderWidth: 1, borderColor: '#FDE68A',
  },
  warnText: { flex: 1, fontSize: 11, color: '#78350F', lineHeight: 16 },

  errorBox: {
    marginHorizontal: 16, marginBottom: 8, padding: 12,
    backgroundColor: '#FEF2F2', borderRadius: 10, borderWidth: 1, borderColor: '#FECACA',
  },
  errorText: { fontSize: 12, color: '#B91C1C' },

  listContent: { paddingHorizontal: 16, paddingBottom: 32 },

  card: {
    backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: '#EEEAF9',
  },
  cardHeader: { flexDirection: 'row', gap: 10 },
  avatar: { width: 44, height: 44, borderRadius: 22 },
  avatarFallback: { backgroundColor: '#F5F3FF', alignItems: 'center', justifyContent: 'center' },
  cardTitleBox: { flex: 1 },
  cardTitle: { fontSize: 14, fontWeight: '700', color: '#111', lineHeight: 19 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 6 },
  tag: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: '#F5F3FF', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2,
  },
  tagText: { fontSize: 10, color: '#534AB7', fontWeight: '600' },

  scoreBox: { alignItems: 'center', justifyContent: 'center', minWidth: 44 },
  scoreValue: { fontSize: 15, fontWeight: '800', color: '#7C3AED' },
  scoreLabel: { fontSize: 9, color: '#9CA3AF' },

  budgetRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 10 },
  budgetText: { fontSize: 12, fontWeight: '700', color: '#085041' },
  occupation: { flex: 1, fontSize: 11, color: '#6B7280' },

  habits: { marginTop: 8, fontSize: 12, color: '#4B5563', lineHeight: 17 },

  emptyBox: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#374151' },
  emptyText: { fontSize: 12, color: '#9CA3AF', textAlign: 'center' },
  exampleBox: { marginTop: 16, alignSelf: 'stretch', gap: 8 },
  exampleTitle: { fontSize: 12, fontWeight: '700', color: '#6B7280', marginBottom: 2 },
  exampleItem: { fontSize: 12, color: '#7C3AED', lineHeight: 18 },
});
