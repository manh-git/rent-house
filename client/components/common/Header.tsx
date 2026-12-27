import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity,
  StyleSheet, SafeAreaView, Platform, Modal, Pressable, Image
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '@/store/authStore';
import { disconnectSocket } from '@/utils/socket';

export function AppHeader() {
  const [showMenu, setShowMenu] = useState(false);
  const router = useRouter();
  const { user, logout } = useAuth();

  const handleLogout = async () =>{
    setShowMenu(false);
    disconnectSocket();
    await logout();
    router.replace('/auth/login')
  }

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>

        {/* ── Brand ─────────────────────────────────────────── */}
        <TouchableOpacity
          style={styles.brand}
          onPress={() => router.push('/')}
          activeOpacity={0.8}
        >
          <View style={styles.logoBox}>
            <Text style={styles.logoText}>T</Text>
          </View>
          <Text style={styles.appName}>TroApp</Text>
        </TouchableOpacity>

        {/* ── Avatar ────────────────────────────────────────── */}
        <TouchableOpacity
          style={styles.avatarButton}
          onPress={() => setShowMenu(true)}
          activeOpacity={0.8}
        >
          {user?.avatarUrl ? (
            <Image 
                source={{ uri: user?.avatarUrl }} 
                style={{ width: '100%', height: '100%' }} 
  />
          ) : (
            <View style={styles.avatarFallbackBox}>
              <Text style={styles.avatarFallback}>
                {user?.name?.[0]?.toUpperCase() ?? '?'}
              </Text>
            </View>
          )}
        </TouchableOpacity>

      </View>
      <Modal
        visible = {showMenu}
        transparent = {true}
        animationType='fade'
        onRequestClose={()=> setShowMenu(false)}
        >
        <Pressable style={styles.modalOverlay} onPress={() => setShowMenu(false)}>
          <View style={styles.menuContainer}>
            
            {/* Nút Thay đổi thông tin */}
            <TouchableOpacity 
              style={styles.menuItem} 
              onPress={() => {
                setShowMenu(false);
                router.push('/profile/update-infor'); // <-- Nhảy đến link của bạn
              }}
            >
              <Ionicons name="person-outline" size={18} color="#374151" />
              <Text style={styles.menuText}>Thay đổi thông tin</Text>
            </TouchableOpacity>

            {/* Đường gạch ngang phân cách */}
            <View style={styles.menuDivider} />

            {/* Nút Đăng xuất */}
            <TouchableOpacity 
              style={[styles.menuItem, styles.menuItemLogout]} 
              onPress={handleLogout}
            >
              <Ionicons name="log-out-outline" size={18} color="#EF4444" />
              <Text style={[styles.menuText, styles.textLogout]}>Đăng xuất</Text>
            </TouchableOpacity>

          </View>
        </Pressable>

      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    backgroundColor: '#4F46E5',
    paddingTop: Platform.OS === 'android' ? 36 : 0,
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 10,
  },

  // ── Brand ───────────────────────────────────────────────────────
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  logoBox: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: '#fff',
    justifyContent: 'center',
    alignItems: 'center',
  },
  logoText: {
    fontSize: 18,
    fontWeight: '900',
    color: '#4F46E5',
  },
  appName: {
    fontSize: 18,
    fontWeight: '700',
    color: '#fff',
    letterSpacing: 0.3,
  },

  // ── Avatar ──────────────────────────────────────────────────────
  avatarButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.6)',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
    backgroundColor: '#818CF8',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarFallbackBox: {
    width: '100%',
    height: '100%',
    backgroundColor: '#818CF8',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarFallback: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  // ── Menu Modal Styles ──────────────────────────────────────────
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)', // Làm tối nền phía sau
    justifyContent: 'flex-start',
    alignItems: 'flex-end',
    paddingTop: Platform.OS === 'ios' ? 100 : 70, // Đẩy menu xuống dưới Header một chút
    paddingHorizontal: 16,
  },
  menuContainer: {
    backgroundColor: '#fff',
    borderRadius: 12,
    width: 200,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5, // Đổ bóng cho Android
    overflow: 'hidden',
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 10,
  },
  menuItemLogout: {
    backgroundColor: '#FEF2F2', // Đổi nền nhẹ cho nút đăng xuất nổi bật
  },
  menuText: {
    fontSize: 14,
    color: '#374151',
    fontWeight: '500',
  },
  textLogout: {
    color: '#EF4444',
  },
  menuDivider: {
    height: 1,
    backgroundColor: '#E5E7EB',
  },
});