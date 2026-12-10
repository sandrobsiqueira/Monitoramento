import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseFullLhmSnapshot,
  pushMachineHistoryPoint,
} from './machineHardwareService';
import type { MachineHardwareHistoryPoint } from '../types/models';

test('parseFullLhmSnapshot extrai todos os 7 subsistemas e lista plana allSensors', () => {
  const sampleTree = {
    id: 0,
    Text: 'Sensor',
    Children: [
      {
        Text: 'WORKSTATION-NOC',
        ImageURL: 'images_icon/computer.png',
        Children: [
          {
            Text: 'ASUS PRIME B550M-A',
            ImageURL: 'images_icon/mainboard.png',
            Children: [
              {
                Text: 'Nuvoton NCT6798D',
                ImageURL: 'images_icon/chip.png',
                Children: [
                  {
                    Text: 'Voltages',
                    Children: [
                      { Text: 'Vcore', Value: '1,248 V', Min: '0,920 V', Max: '1,360 V', SensorId: '/lpc/nct6798d/voltage/0' },
                      { Text: '+12V', Value: '12,096 V', Min: '12,000 V', Max: '12,144 V', SensorId: '/lpc/nct6798d/voltage/1' },
                    ],
                  },
                  {
                    Text: 'Temperatures',
                    Children: [
                      { Text: 'System', Value: '36,5 °C', Min: '31,0 °C', Max: '41,0 °C', SensorId: '/lpc/nct6798d/temperature/0' },
                    ],
                  },
                  {
                    Text: 'Fans',
                    Children: [
                      { Text: 'Fan #1', Value: '1320 RPM', Min: '900 RPM', Max: '1800 RPM', SensorId: '/lpc/nct6798d/fan/0' },
                    ],
                  },
                ],
              },
            ],
          },
          {
            Text: 'AMD Ryzen 7 5800X',
            ImageURL: 'images_icon/cpu.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [
                  { Text: 'Core (Tctl/Tdie)', Value: '61,4 °C', Min: '40,0 °C', Max: '79,0 °C', SensorId: '/amdcpu/0/temperature/2' },
                  { Text: 'CPU Core #1', Value: '58,0 °C', Min: '39,0 °C', Max: '75,0 °C', SensorId: '/amdcpu/0/temperature/3' },
                  { Text: 'CPU Core #2', Value: '60,0 °C', Min: '40,0 °C', Max: '76,0 °C', SensorId: '/amdcpu/0/temperature/4' },
                ],
              },
              {
                Text: 'Loads',
                Children: [
                  { Text: 'CPU Total', Value: '34,5 %', Min: '2,0 %', Max: '95,0 %', SensorId: '/amdcpu/0/load/0' },
                  { Text: 'Core #1', Value: '41,0 %', Min: '1,0 %', Max: '100,0 %', SensorId: '/amdcpu/0/load/1' },
                  { Text: 'Core #2', Value: '28,0 %', Min: '1,0 %', Max: '98,0 %', SensorId: '/amdcpu/0/load/2' },
                ],
              },
              {
                Text: 'Clocks',
                Children: [
                  { Text: 'Core #1', Value: '4550 MHz', Min: '3600 MHz', Max: '4850 MHz', SensorId: '/amdcpu/0/clock/1' },
                  { Text: 'Core #2', Value: '4450 MHz', Min: '3600 MHz', Max: '4800 MHz', SensorId: '/amdcpu/0/clock/2' },
                ],
              },
              {
                Text: 'Powers',
                Children: [
                  { Text: 'Package', Value: '72,8 W', Min: '22,0 W', Max: '118,5 W', SensorId: '/amdcpu/0/power/0' },
                ],
              },
            ],
          },
          {
            Text: 'Generic Memory',
            ImageURL: 'images_icon/ram.png',
            Children: [
              {
                Text: 'Loads',
                Children: [
                  { Text: 'Memory', Value: '52,0 %', Min: '40,0 %', Max: '70,0 %', SensorId: '/ram/load/0' },
                  { Text: 'Virtual Memory', Value: '44,0 %', Min: '30,0 %', Max: '60,0 %', SensorId: '/ram/load/1' },
                ],
              },
              {
                Text: 'Data',
                Children: [
                  { Text: 'Memory Used', Value: '16,5 GB', Min: '12,0 GB', Max: '20,0 GB', SensorId: '/ram/data/0' },
                  { Text: 'Memory Available', Value: '15,5 GB', Min: '12,0 GB', Max: '20,0 GB', SensorId: '/ram/data/1' },
                ],
              },
            ],
          },
          {
            Text: 'NVIDIA GeForce RTX 3060',
            ImageURL: 'images_icon/nvidia.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [
                  { Text: 'GPU Core', Value: '54,0 °C', Min: '36,0 °C', Max: '72,0 °C', SensorId: '/gpu-nvidia/0/temperature/0' },
                ],
              },
              {
                Text: 'Loads',
                Children: [
                  { Text: 'GPU Core', Value: '24,0 %', Min: '0,0 %', Max: '99,0 %', SensorId: '/gpu-nvidia/0/load/0' },
                ],
              },
              {
                Text: 'SmallData',
                Children: [
                  { Text: 'GPU Memory Used', Value: '3072 MB', Min: '800 MB', Max: '9000 MB', SensorId: '/gpu-nvidia/0/smalldata/1' },
                  { Text: 'GPU Memory Total', Value: '12288 MB', Min: '12288 MB', Max: '12288 MB', SensorId: '/gpu-nvidia/0/smalldata/2' },
                ],
              },
              {
                Text: 'Clocks',
                Children: [
                  { Text: 'GPU Core', Value: '1837 MHz', Min: '210 MHz', Max: '1950 MHz', SensorId: '/gpu-nvidia/0/clock/0' },
                ],
              },
              {
                Text: 'Fans',
                Children: [
                  { Text: 'GPU Fan', Value: '1450 RPM', Min: '0 RPM', Max: '2400 RPM', SensorId: '/gpu-nvidia/0/fan/0' },
                ],
              },
              {
                Text: 'Powers',
                Children: [
                  { Text: 'GPU Package', Value: '68,5 W', Min: '14,0 W', Max: '170,0 W', SensorId: '/gpu-nvidia/0/power/0' },
                ],
              },
            ],
          },
          {
            Text: 'Samsung SSD 980 PRO 1TB',
            ImageURL: 'images_icon/hdd.png',
            Children: [
              {
                Text: 'Temperatures',
                Children: [
                  { Text: 'Temperature', Value: '41,0 °C', Min: '32,0 °C', Max: '53,0 °C', SensorId: '/nvme/0/temperature/0' },
                ],
              },
              {
                Text: 'Levels',
                Children: [
                  { Text: 'Remaining Life', Value: '98,0 %', Min: '98,0 %', Max: '98,0 %', SensorId: '/nvme/0/level/0' },
                ],
              },
              {
                Text: 'Throughput',
                Children: [
                  { Text: 'Read Rate', Value: '124,5 MB/s', Min: '0,0 MB/s', Max: '1500,0 MB/s', SensorId: '/nvme/0/throughput/0' },
                  { Text: 'Write Rate', Value: '42,0 MB/s', Min: '0,0 MB/s', Max: '900,0 MB/s', SensorId: '/nvme/0/throughput/1' },
                ],
              },
            ],
          },
          {
            Text: 'Ethernet',
            ImageURL: 'images_icon/nic.png',
            Children: [
              {
                Text: 'Throughput',
                Children: [
                  { Text: 'Download Speed', Value: '12,5 MB/s', Min: '0,0 B/s', Max: '85,0 MB/s', SensorId: '/nic/0/throughput/7' },
                  { Text: 'Upload Speed', Value: '2,5 MB/s', Min: '0,0 B/s', Max: '20,0 MB/s', SensorId: '/nic/0/throughput/8' },
                ],
              },
            ],
          },
          {
            Text: 'Battery',
            ImageURL: 'images_icon/battery.png',
            Children: [
              {
                Text: 'Levels',
                Children: [
                  { Text: 'Charge Level', Value: '87,0 %', Min: '80,0 %', Max: '100,0 %', SensorId: '/battery/0/level/0' },
                  { Text: 'Degradation Level', Value: '6,5 %', Min: '6,5 %', Max: '6,5 %', SensorId: '/battery/0/level/1' },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseFullLhmSnapshot(sampleTree);
  assert.equal(parsed.active, true);
  assert.equal(parsed.cpuModel, 'AMD Ryzen 7 5800X');
  assert.equal(parsed.cpuTotalLoad, 34.5);
  assert.equal(parsed.cpuPackageTemp, 61.4);
  assert.equal(parsed.cpuPowerW, 72.8);
  assert.equal(parsed.cpuClockMhz, 4500);
  assert.equal(parsed.cpuCores.size, 2);
  assert.equal(parsed.cpuCores.get(0)?.temp_c, 58);

  assert.equal(parsed.ramPercent, 52);
  assert.equal(parsed.virtualPercent, 44);

  assert.equal(parsed.gpus.length, 1);
  assert.equal(parsed.gpus[0].name, 'NVIDIA GeForce RTX 3060');
  assert.equal(parsed.gpus[0].temp_c, 54);
  assert.equal(parsed.gpus[0].load_pct, 24);
  assert.equal(parsed.gpus[0].vram_percent, 25);
  assert.equal(parsed.gpus[0].fan_rpm, 1450);
  assert.equal(parsed.gpus[0].power_w, 68.5);

  assert.equal(parsed.physicalDisks.length, 1);
  assert.equal(parsed.physicalDisks[0].temp_c, 41);
  assert.equal(parsed.physicalDisks[0].health_pct, 98);
  assert.equal(parsed.physicalDisks[0].read_mbps, 124.5);
  assert.equal(parsed.physicalDisks[0].write_mbps, 42);

  assert.equal(parsed.motherboard.model, 'ASUS PRIME B550M-A');
  assert.equal(parsed.motherboard.chipset, 'Nuvoton NCT6798D');
  assert.equal(parsed.motherboard.temperatures.length, 1);
  assert.equal(parsed.motherboard.fans.length, 1);
  assert.equal(parsed.motherboard.fans[0].rpm, 1320);
  assert.equal(parsed.motherboard.voltages.length, 2);

  const nic = parsed.nicRates.get('Ethernet');
  assert.ok(nic);
  assert.equal(nic.rx_mbps, 100);
  assert.equal(nic.tx_mbps, 20);

  assert.equal(parsed.battery?.present, true);
  assert.equal(parsed.battery?.percent, 87);
  assert.equal(parsed.battery?.wear_level_pct, 6.5);

  assert.ok(parsed.allSensors.length >= 25);
  assert.ok(parsed.allSensors.some((s) => s.categoria === 'CPU' && s.tipo === 'Temperature'));
  assert.ok(parsed.allSensors.some((s) => s.categoria === 'Placa-mãe' && s.tipo === 'Voltage'));
});

test('pushMachineHistoryPoint mantém janela circular de no máximo 60 pontos', () => {
  const buf: MachineHardwareHistoryPoint[] = [];
  for (let i = 1; i <= 75; i += 1) {
    pushMachineHistoryPoint(buf, {
      timestamp: `2026-12-10T00:00:${String(i).padStart(2, '0')}Z`,
      label: `p${i}`,
      cpu_pct: i,
      ram_pct: 50,
      cpu_temp_c: 55,
      gpu_temp_c: null,
      disk_temp_c: 40,
      net_rx_mbps: 1.5,
      net_tx_mbps: 0.4,
      disk_read_mbps: 2,
      disk_write_mbps: 1,
    });
  }
  assert.equal(buf.length, 60);
  assert.equal(buf[0].label, 'p16');
  assert.equal(buf[59].label, 'p75');
});

test('parseFullLhmSnapshot classifica APU AMD Ryzen com Radeon Graphics como CPU e converte °F para °C', () => {
  const apuTree = {
    Text: 'Sensor',
    Children: [
      {
        Text: 'ESCRITORIO',
        ImageURL: 'images_icon/computer.png',
        Children: [
          {
            Text: 'AMD Ryzen 5 5600GT with Radeon Graphics',
            ImageURL: 'images_icon/cpu.png',
            Children: [
              {
                Text: 'Powers',
                Children: [
                  { Text: 'Package', Value: '12,2 W', SensorId: '/amdcpu/0/power/0', Type: 'Power' },
                ],
              },
              {
                Text: 'Clocks',
                Children: [
                  { Text: 'Bus Speed', Value: '99,8 MHz', SensorId: '/amdcpu/0/clock/0', Type: 'Clock' },
                  { Text: 'Cores (Average)', Value: '4486,0 MHz', SensorId: '/amdcpu/0/clock/1', Type: 'Clock' },
                  { Text: 'Core #1', Value: '4500,0 MHz', SensorId: '/amdcpu/0/clock/3', Type: 'Clock' },
                  { Text: 'Core #1 (Effective)', Value: '297,0 MHz', SensorId: '/amdcpu/0/clock/4', Type: 'Clock' },
                ],
              },
              {
                Text: 'Temperatures',
                Children: [
                  { Text: 'Core (Tctl/Tdie)', Value: '126,1 °F', SensorId: '/amdcpu/0/temperature/2', Type: 'Temperature' },
                ],
              },
              {
                Text: 'Load',
                Children: [
                  { Text: 'CPU Total', Value: '10,3 %', SensorId: '/amdcpu/0/load/0', Type: 'Load' },
                  { Text: 'CPU Core #1', Value: '10,9 %', SensorId: '/amdcpu/0/load/2', Type: 'Load' },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const parsed = parseFullLhmSnapshot(apuTree);
  assert.equal(parsed.active, true);
  assert.equal(parsed.cpuModel, 'AMD Ryzen 5 5600GT with Radeon Graphics');
  assert.equal(parsed.gpus.length, 0);
  assert.equal(parsed.cpuTotalLoad, 10.3);
  assert.equal(parsed.cpuPowerW, 12.2);
  assert.equal(parsed.cpuClockMhz, 4486);
  // 126.1 °F -> 52.3 °C
  assert.equal(parsed.cpuPackageTemp, 52.3);
  const tempSensor = parsed.allSensors.find((s) => s.nome === 'Core (Tctl/Tdie)');
  assert.ok(tempSensor);
  assert.equal(tempSensor.categoria, 'CPU');
  assert.equal(tempSensor.unidade, '°C');
  assert.equal(tempSensor.valor_atual, 52.3);
});
