"""本機測試用假 ADAM-6051：DI 0~11 隨機跳、DO coil 16~17 可寫。用法：python fake_adam.py [port]"""
import asyncio, random, sys
from pymodbus.datastore import ModbusSequentialDataBlock, ModbusSlaveContext, ModbusServerContext
from pymodbus.server import StartAsyncTcpServer

async def main(port):
    di = ModbusSequentialDataBlock(0, [0] * 16)
    store = ModbusSlaveContext(di=di, co=ModbusSequentialDataBlock(0, [0] * 32), zero_mode=True)
    async def jiggle():
        while True:
            await asyncio.sleep(3)
            i = random.randrange(12); di.setValues(i, [1 - di.getValues(i, 1)[0]])
    asyncio.create_task(jiggle())
    await StartAsyncTcpServer(context=ModbusServerContext(slaves=store, single=True), address=("127.0.0.1", port))

asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 5020))
