// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title AgentResolver - a minimal ENS resolver owned by the agent.
/// @notice Why this exists: the shared ENSv2 PublicResolver authorizes
/// record writes through the legacy ENSv1 NameWrapper, which names
/// registered natively in ENSv2 never populate - so a v2-native name
/// cannot write records to it (verified on-chain). This resolver keeps
/// the standard node-based addr/text interface and restricts writes to
/// the name's owner (the agent wallet). Any resolver-aware tool - the
/// Universal Resolver, the project dashboard, this repo's ens.js - reads
/// it through the normal registry -> resolver -> record path.
contract AgentResolver {
    address public owner;

    mapping(bytes32 => address) private _addrs;
    mapping(bytes32 => mapping(string => string)) private _texts;

    event AddrChanged(bytes32 indexed node, address a);
    event TextChanged(bytes32 indexed node, string indexed key, string value);

    constructor(address _owner) {
        owner = _owner;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    function setAddr(bytes32 node, address a) external onlyOwner {
        _addrs[node] = a;
        emit AddrChanged(node, a);
    }

    function addr(bytes32 node) external view returns (address) {
        return _addrs[node];
    }

    function setText(bytes32 node, string calldata key, string calldata value) external onlyOwner {
        _texts[node][key] = value;
        emit TextChanged(node, key, value);
    }

    function text(bytes32 node, string calldata key) external view returns (string memory) {
        return _texts[node][key];
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x3b3b57de // addr(bytes32)
            || interfaceId == 0x59d1d43c // text(bytes32,string)
            || interfaceId == 0x01ffc9a7; // ERC165
    }
}
