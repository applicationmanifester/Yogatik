/**
 * SSOAdmin — Enterprise SSO (SAML/OIDC) + Admin console.
 * Admin dashboard for user management and platform stats.
 */

import React, { useState, useEffect } from 'react';
import { Shield, Users, BarChart3, Settings, Lock, LogOut, Bot, X } from 'lucide-react';
import { getBackendToken } from '../firebaseAuth';

const API_BASE = import.meta.env.VITE_API_BASE || import.meta.env.VITE_YOGATIK_API_URL || 'http://localhost:3001';

export default function SSOAdmin({ onClose }) {
  const [tab, setTab] = useState('overview');
  const [users, setUsers] = useState([]);
  const [stats, setStats] = useState({});

  useEffect(() => {
    loadStats();
    loadUsers();
  }, []);

  const loadStats = async () => {
    try {
      const token = await getBackendToken();
      const res = await fetch(`${API_BASE}/v1/admin/stats`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.ok) setStats(await res.json());
    } catch (e) { console.error(e); }
  };

  const loadUsers = async () => {
    try {
      const token = await getBackendToken();
      const res = await fetch(`${API_BASE}/v1/admin/users`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.ok) { const d = await res.json(); setUsers(d.users || []); }
    } catch (e) { console.error(e); }
  };

  const ssoProviders = [
    { name: 'Google Workspace', protocol: 'OIDC', icon: 'G', color: 'bg-red-500' },
    { name: 'Microsoft Entra ID', protocol: 'SAML', icon: 'M', color: 'bg-blue-600' },
    { name: 'Okta', protocol: 'OIDC', icon: 'O', color: 'bg-indigo-600' },
    { name: 'GitHub', protocol: 'OIDC', icon: 'cat', color: 'bg-slate-800' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-indigo-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">SSO + Admin Console</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 flex">
        {/* Sidebar */}
        <div className="w-64 border-r border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex flex-col">
          <div className="p-4 border-b border-slate-200 dark:border-slate-700">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Admin</h3>
            <p className="text-xs text-slate-500 mt-1">Enterprise controls</p>
          </div>
          <nav className="flex-1 space-y-1 p-3">
            {[ {id:'overview',label:'Overview',icon:BarChart3},{id:'users',label:'Users',icon:Users},{id:'sso',label:'SSO Providers',icon:Lock},{id:'settings',label:'Settings',icon:Settings} ].map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`w-flex flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition ${tab === item.id ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 font-medium border-r-2 border-indigo-500 dark:border-indigo-500' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'}`}
              >
                                <item.icon className="w-4 h-4" />
                {item.label}
              </button>
            ))}
          </nav>
          <div className="p-4 border-t border-slate-200 dark:border-slate-700">
            <button onClick={onClose} className="w-full py-2 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 font-medium flex items-center justify-center gap-2">
              <LogOut className="w-4 h-4" /> Exit Admin
            </button>
          </div>
        </div>

        {/* Main content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {tab === 'overview' && (
            <>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Platform Overview</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                {[ {label:'Total Users',value:stats.totalUsers || 0,icon:Users,color:'bg-blue-500'},{label:'Total Chats',value:stats.totalChats || 0,icon:BarChart3,color:'bg-indigo-500'},{label:'Custom Bots',value:stats.totalBots || 0,icon:Bot,color:'bg-purple-500'} ].map((card) => (
                  <div key={card.label} className="p-4 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                    <div className={`w-10 h-10 rounded-lg ${card.color} flex items-center justify-center text-white mb-3`}>{card.icon === 'Bot' ? <Bot className="w-5 h-5" /> : card.icon === 'Users' ? <Users className="w-5 h-5" /> : <BarChart3 className="w-5 h-5" />}</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-white">{card.value}</div>
                    <div className="text-xs text-slate-500 mt-1">{card.label}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'users' && (
            <>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">User Management</h3>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700">
                      <th className="pb-3 text-sm font-medium text-slate-500">User</th>
                      <th className="pb-3 text-sm font-medium text-slate-500">Role</th>
                      <th className="pb-3 text-sm font-medium text-slate-500">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.length === 0 && (
                      <tr><td colSpan="3" className="py-8 text-center text-sm text-slate-400">No users found.</td></tr>
                    )}
                    {users.map((u) => (
                      <tr key={u.id} className="border-b border-slate-100 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition">
                        <td className="py-3 text-sm text-slate-900 dark:text-white">{u.email}</td>
                        <td className="py-3 text-sm"><span className={`px-2 py-1 rounded-full text-xs ${u.role === 'admin' ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' : 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'}`}>{u.role}</span></td>
                        <td className="py-3 text-sm"><span className="w-2 h-2 rounded-full bg-green-500"></span> Active</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {tab === 'sso' && (
            <>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">SSO Providers</h3>
              <p className="text-sm text-slate-500 mt-1 mb-6">Configure SAML/OIDC connectors for enterprise single sign-on.</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {ssoProviders.map((p) => (
                  <div key={p.name} className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                    <div className={`w-9 h-9 rounded-lg ${p.color} flex items-center justify-center text-white mb-3`}>{p.icon}</div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">{p.name}</div>
                    <div className="text-xs text-slate-500 mt-1">{p.protocol}</div>
                    <button className="mt-3 w-full py-2 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-medium hover:bg-slate-200 dark:hover:bg-slate-600">
                      Configure
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'settings' && (
            <>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Admin Settings</h3>
              <div className="mt-4 space-y-4 p-4 bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-700 dark:text-slate-300">Require email verification</span>
                  <input type="checkbox" className="rounded" defaultChecked />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-700 dark:text-slate-300">Session timeout (hours)</span>
                  <input type="number" defaultValue={24} className="w-24 rounded border border-slate-300 dark:border-slate-600 p-1" />
                </div>
                <button className="w-full py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium">Save Settings</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
