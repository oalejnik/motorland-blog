// Настройки запуска блога через pm2: pm2 start ecosystem.config.js
module.exports = {
  apps: [{
    name: 'motorland-blog',
    script: 'server.js',
    cwd: __dirname,
    instances: 1,            // SQLite — один процесс
    exec_mode: 'fork',
    max_memory_restart: '700M',
    env: { NODE_ENV: 'production' },
    out_file: 'logs/out.log',
    error_file: 'logs/error.log',
    merge_logs: true,
    time: true,
  }],
};
